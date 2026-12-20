#!/usr/bin/env node
/* Put a pinned helper where the app and the installer expect it: vendor/engine/<os>-<arch>/ for llama.cpp,
   vendor/tunnel/<os>-<arch>/ for the WireGuard helper.
   node scripts/fetch-engine.mjs [--tunnel] [--platform darwin|win32|linux] [--arch x64|arm64] [--if-missing] */
import path from "node:path";
import {fileURLToPath} from "node:url";
import {ENGINE, fetchEngine, findEngine, vendorName} from "../engine.mjs";
import {TUNNEL, fetchTunnel, findTunnel} from "../tunnel.mjs";

const a = process.argv.slice(2), val = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
const platform = val("--platform") || process.platform, arch = val("--arch") || process.arch, soft = a.includes("--if-missing");
const T = a.includes("--tunnel")
  ? {dir: "tunnel", pin: TUNNEL, fetch: fetchTunnel, find: findTunnel, env: "IGLOO_WIREPROXY", name: "WireGuard helper (wireproxy)"}
  : {dir: "engine", pin: ENGINE, fetch: fetchEngine, find: findEngine, env: "IGLOO_LLAMA_SERVER", name: "llama.cpp"};
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "vendor", T.dir, vendorName(platform, arch));
if (soft && (T.find([dest], platform) || process.env[T.env])) process.exit(0);
if (!T.pin.builds[`${platform}-${arch}`]){
  // Not fatal for running from source: the station falls back to one on the PATH.
  console.warn(`No ready-made ${T.name} for ${platform} ${arch}. Install it yourself, or set ${T.env}.`);
  process.exit(soft ? 0 : 1);
}
let last = 0;
try {
  const e = await T.fetch(dest, {platform, arch, onProgress: (d, t) => { const p = t ? Math.floor(d / t * 10) : 0; if (p !== last){ last = p; process.stdout.write(`\r${T.name} ${T.pin.tag} for ${platform} ${arch}: ${p * 10}%`); } }});
  console.log(`\nReady: ${e.bin}`);
} catch (e) {
  console.error("\n" + e.message);
  process.exit(soft ? 0 : 1);   // from source, the station will try again itself when it is first needed
}
