/* The engine: llama.cpp's llama-server, the program that actually runs a model.
   The installers ship it inside the app (scripts/fetch-engine.mjs puts it in vendor/ before packaging). When the app runs
   from source, or headless with `node station.mjs`, and no engine is found, the station fetches the same pinned build itself.
   Either way it is one exact release of llama.cpp, checked against the sha256 written here before anything is unpacked. */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import {once} from "node:events";
import {spawn} from "node:child_process";

export const ENGINE = {
  tag: "b13517",
  base: "https://github.com/ggml-org/llama.cpp/releases/download",
  /* The Vulkan builds use any vendor's GPU and fall back to the CPU by themselves; macOS builds use Metal. */
  builds: {
    "darwin-arm64": {file: "llama-b13517-bin-macos-arm64.tar.gz", sha256: "921f7afc58a1653a4ac2ba92c52302b543507541a932b730a1e7c136ffe0f146"},
    "linux-x64": {file: "llama-b13517-bin-ubuntu-vulkan-x64.tar.gz", sha256: "c0cee0e0f2b61637d3f432604ea959b5bb3a0b52eacab6f659041973e65303d7"},
    "linux-arm64": {file: "llama-b13517-bin-ubuntu-vulkan-arm64.tar.gz", sha256: "623b86cd90621bd323e5953d438450cb45e6971f64e6983b3e992532641d1fbb"},
    "win32-x64": {file: "llama-b13517-bin-win-vulkan-x64.zip", sha256: "2a1700320046a45e821c579513b0c9592fc6e18e6cbd1827b8b3ab9188525c59"},
    "win32-arm64": {file: "llama-b13517-bin-win-cpu-arm64.zip", sha256: "93d4532ba69091821db025d34a362c8d48f5895c8648d16823a38ff8fea4ebe5"}
  }
};
export const engineName = (platform = process.platform) => platform === "win32" ? "llama-server.exe" : "llama-server";
/* electron-builder's names for the same thing, used for the vendor/ folder: mac-arm64, win-x64, linux-x64. */
export const vendorName = (platform = process.platform, arch = process.arch) => `${{darwin: "mac", win32: "win"}[platform] || platform}-${arch}`;

/* The first of these folders that holds an engine. */
export function findEngine(dirs, platform = process.platform){
  for (const dir of dirs.filter(Boolean)){
    const bin = path.join(dir, engineName(platform));
    if (fs.existsSync(bin)) return {bin, dir};
  }
  return null;
}

/* Unpack a .zip with nothing but zlib. Enough for release archives: stored and deflated entries, no zip64, no encryption. */
export async function unzip(file, dest){
  const buf = await fsp.readFile(file);
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("Not a zip file.");
  const count = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16);
  const root = path.resolve(dest) + path.sep;
  for (let i = 0; i < count; i++){
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("The zip file is damaged.");
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const mode = buf.readUInt32LE(p + 38) >>> 16, local = buf.readUInt32LE(p + 42), name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    const out = path.resolve(dest, name);
    if (!out.startsWith(root)) throw new Error("The zip file names a path outside its folder.");
    if (name.endsWith("/")){ await fsp.mkdir(out, {recursive: true}); continue; }
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), raw = buf.subarray(start, start + csize);
    if (method !== 0 && method !== 8) throw new Error(`The zip file uses a compression this app can't read (${method}).`);
    await fsp.mkdir(path.dirname(out), {recursive: true});
    await fsp.writeFile(out, method === 8 ? zlib.inflateRawSync(raw) : raw, {mode: (mode & 0o777) || 0o644});
  }
}
const run = (cmd, args, cwd) => new Promise((res, rej) => {
  const c = spawn(cmd, args, {cwd, stdio: ["ignore", "ignore", "pipe"]}); let err = "";
  c.stderr.on("data", d => { err = (err + d).slice(-500); });
  c.once("error", rej); c.once("exit", code => code ? rej(new Error(`${cmd} failed: ${err.trim()}`)) : res());
});

/* Of everything a llama.cpp release ships, the app needs the server, the libraries it loads, and the licence. */
const keep = (name, platform) => name === engineName(platform) || /^LICENSE/i.test(name) || (/\.(dll|dylib)$|\.so(\.[\d.]+)?$/i.test(name) && (!/-impl\./.test(name) || /server-impl\./.test(name)));

/* Download one file of a pinned release, check it against its sha256, and unpack it into `dest`.
   `keep(name)` says which top-level entries the app needs; `must` is the file that has to be there afterwards. */
export async function fetchRelease(dest, {url, file, sha256, keep: wanted, must, what = "download", meta = {}, onProgress, signal}){
  await fsp.mkdir(path.dirname(dest), {recursive: true});
  const archive = dest + "." + file.split(".").pop() + ".download", tmp = dest + ".unpack";
  try {
    let r;
    try { r = await fetch(url, {signal}); } catch (e) { throw new Error(`Couldn't download ${what}. Check your connection.`); }
    if (!r.ok) throw new Error(`Couldn't download ${what}: the server answered ${r.status}.`);
    const total = +r.headers.get("content-length") || 0, hash = crypto.createHash("sha256"), out = fs.createWriteStream(archive);
    let done = 0;
    try { for await (const c of r.body){ hash.update(c); done += c.length; onProgress?.(done, total); if (!out.write(c)) await once(out, "drain"); } }
    finally { await new Promise(res => out.end(res)); }
    if (hash.digest("hex") !== sha256) throw new Error(`The download of ${what} didn't match its checksum, so it was thrown away. Try again.`);
    await fsp.rm(tmp, {recursive: true, force: true}); await fsp.mkdir(tmp, {recursive: true});
    // tar gets names relative to the folder: some tars on Windows read "D:\..." as a remote host
    if (file.endsWith(".zip")) await unzip(archive, tmp); else await run("tar", ["-xzf", path.basename(archive), "-C", path.basename(tmp)], path.dirname(dest));
    // some releases wrap everything in one folder, some don't
    let src = tmp; const top = await fsp.readdir(tmp);
    if (top.length === 1 && (await fsp.stat(path.join(tmp, top[0]))).isDirectory()) src = path.join(tmp, top[0]);
    for (const name of await fsp.readdir(src)) if (!wanted(name)) await fsp.rm(path.join(src, name), {recursive: true, force: true});
    if (!fs.existsSync(path.join(src, must))) throw new Error(`The download of ${what} didn't contain ${must}.`);
    await fsp.writeFile(path.join(src, "engine.json"), JSON.stringify({...meta, file, sha256}));
    await fsp.rm(dest, {recursive: true, force: true}); await fsp.rename(src, dest);
    return {bin: path.join(dest, must), dir: dest};
  } finally {
    await fsp.rm(archive, {force: true}); await fsp.rm(tmp, {recursive: true, force: true});
  }
}

/* Download the pinned llama.cpp build for a platform, check it, and unpack it into `dest`. Returns {bin, dir}. */
export async function fetchEngine(dest, {platform = process.platform, arch = process.arch, base = process.env.IGLOO_ENGINE_BASE || ENGINE.base, pin = ENGINE, onProgress, signal} = {}){
  const b = pin.builds[`${platform}-${arch}`];
  if (!b) throw new Error(`There is no ready-made llama.cpp build for ${platform} ${arch}. Install llama.cpp yourself and set IGLOO_LLAMA_SERVER to the path of llama-server.`);
  return fetchRelease(dest, {url: `${base}/${pin.tag}/${b.file}`, file: b.file, sha256: b.sha256, keep: name => keep(name, platform), must: engineName(platform),
    what: `the model engine (llama.cpp ${pin.tag})`, meta: {tag: pin.tag}, onProgress, signal});
}
