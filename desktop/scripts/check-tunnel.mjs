#!/usr/bin/env node
/* A real WireGuard tunnel on this one machine, end to end: the station starts the bundled helper as this computer's end,
   a second copy of the helper plays the phone with the profile the station hands out, and the phone's requests are made
   through the tunnel. A release check; the everyday tests use a stand-in for the helper.
   node scripts/check-tunnel.mjs */
import {spawn} from "node:child_process";
import http from "node:http";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {fileURLToPath} from "node:url";
import {createStation} from "../station.mjs";
import {findTunnel} from "../tunnel.mjs";
import {vendorName} from "../engine.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "vendor", "tunnel", vendorName());
const bin = process.env.IGLOO_WIREPROXY || findTunnel([dir])?.bin;
if (!bin){ console.error(`No WireGuard helper in ${dir}. Run: npm run engine`); process.exit(1); }
const sleep = ms => new Promise(r => setTimeout(r, ms)), free = () => new Promise(r => { const x = net.createServer().listen(0, "127.0.0.1", () => { const p = x.address().port; x.close(() => r(p)); }); });
const home = await fsp.mkdtemp(path.join(os.tmpdir(), "igloo-wg-"));
const S = await createStation({home, port: 0, mock: true, tunnelBin: bin, mockDelay: 1});
const admin = async (p, body) => (await fetch(S.url + p, {headers: {"x-igloo-admin": S.adminKey, ...(body ? {"content-type": "application/json"} : {})}, ...(body ? {method: "POST", body: JSON.stringify(body)} : {})})).json();
let phone = null, failed = false;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`); if (!ok) failed = true; };
try {
  const start = await admin("/igloo/pair/start", {via: "wireguard"}), local = await free(), conf = path.join(home, "phone.conf");
  if (!start.wg?.profiles[0]) throw new Error("This machine has no network address to put in a profile.");
  // the phone's profile exactly as issued, pointed at this machine, plus a local door into the tunnel for this script to knock on
  await fsp.writeFile(conf, start.wg.profiles[0].conf.replace(/^Endpoint = .*$/m, `Endpoint = 127.0.0.1:${S.cfg.tunnel.port}`) + `\n[TCPClientTunnel]\nBindAddress = 127.0.0.1:${local}\nTarget = 10.177.17.1:80\n`, {mode: 0o600});
  phone = spawn(bin, ["-c", conf], {stdio: ["ignore", "ignore", "pipe"]}); let log = ""; phone.stderr.on("data", d => { log = (log + d).slice(-4000); });
  const req = (p, {method = "GET", body, headers = {}} = {}) => new Promise((res, rej) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({host: "127.0.0.1", port: local, path: p, method, timeout: 8000, headers: {host: "10.177.17.1", ...(data ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...headers}},
      x => { let t = ""; x.on("data", d => { t += d; }); x.on("end", () => { let json = null; try { json = JSON.parse(t); } catch {} res({status: x.statusCode, json, bytes: t.length}); }); });
    r.on("timeout", () => r.destroy(new Error("timed out"))); r.on("error", rej); r.end(data);
  });
  let hello = null;
  for (let i = 0; i < 40 && !hello; i++){ try { hello = await req("/igloo/hello"); } catch { await sleep(250); } }
  if (!hello) throw new Error("The tunnel never carried a request.\n" + log.split("\n").slice(-8).join("\n"));
  check("a request crosses the tunnel and is nobody until paired", hello.status === 200 && hello.json.level === "none");
  check("admin actions are refused through the tunnel", (await req("/igloo/devices")).status === 403 && (await req("/igloo/pair/start", {method: "POST"})).status === 403);
  check("the page loads through the tunnel", await req("/").then(r => r.status === 200 && r.bytes > 100000));
  const o = {origin: "http://10.177.17.1"}, paired = await req("/igloo/pair", {method: "POST", headers: o, body: {key: S.state.pair.key, name: "Test phone"}});
  const auth = {...o, authorization: "Bearer " + paired.json?.token};
  check("the phone pairs through the tunnel", paired.status === 200 && (await req("/igloo/hello", {headers: auth})).json.level === "play");
  const ask = await req("/ask", {method: "POST", headers: auth, body: {prompt: "Say hello."}});
  check("a line comes back through the tunnel", ask.status === 200 && !!ask.json.text, JSON.stringify(ask.json?.text || ""));
  const big = await req("/v1/chat/completions", {method: "POST", headers: auth, body: {messages: [{role: "user", content: "x".repeat(200000)}]}});
  check("a 200 KB request (many packets) survives", big.status === 200 && !!big.json.choices);
  await fetch(S.url + "/igloo/devices/" + (await admin("/igloo/devices")).devices[0].id, {method: "DELETE", headers: {"x-igloo-admin": S.adminKey}});
  let after; try { after = (await req("/igloo/hello", {headers: auth})).status; } catch { after = 0; }
  check("a removed phone can no longer get through", after !== 200, after ? `(status ${after})` : "(no route)");
} catch (e) { console.error(e.message); failed = true; }
finally { phone?.kill(); await S.close(); await fsp.rm(home, {recursive: true, force: true}); }
process.exit(failed ? 1 : 0);
