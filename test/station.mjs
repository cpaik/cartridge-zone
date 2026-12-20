/* node test/station.mjs : the desktop station against a fake Hugging Face and a fake llama-server. Everything stays on 127.0.0.1. */
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {fileURLToPath} from "node:url";
import {createStation, normalize, chooseFiles, lanAddresses} from "../desktop/station.mjs";
import {CATALOG, CATALOG_VERSION, TIER_ORDER, tierForName, cleanCatalog} from "../desktop/catalog.mjs";
import {ENGINE, fetchEngine, findEngine, unzip, vendorName} from "../desktop/engine.mjs";
import {parseDevices, describeHardware, recommend} from "../desktop/hardware.mjs";
import {qrMatrix, qrSvg} from "../desktop/qr.mjs";
import {TUNNEL, wgKeys, wgPublic, isKey, phoneConf, serverConf, cleanEndpoint, freeAddress, fetchTunnel} from "../desktop/tunnel.mjs";
import {upnp, natpmp, openPort, isPublicIp} from "../desktop/portmap.mjs";
import dgram from "node:dgram";
import net from "node:net";
import zlib from "node:zlib";
import {execFileSync} from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
let passed = 0; const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;){ const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting"); await sleep(40); } };

/* a fake Hugging Face: one repo with a Q4 and a Q8 file, range requests, and counters to see what was asked for */
const WEIGHTS = crypto.randomBytes(300000), SHA = crypto.createHash("sha256").update(WEIGHTS).digest("hex");
const hfLog = [];
let cutAfter = 0;   // when set, the next download is cut off after this many bytes
let holdBig = null;  // when set, the Big download waits for this promise
const hfServer = http.createServer(async (req, res) => {
  hfLog.push(`${req.method} ${req.url}${req.headers.range ? " " + req.headers.range : ""}`);
  if (req.url.startsWith("/api/models/test/Tiny-GGUF/tree/main")) return res.end(JSON.stringify([
    {type: "file", path: "README.md", size: 10}, {type: "file", path: "tiny-Q8_0.gguf", size: 999, lfs: {oid: "0", size: 999}},
    {type: "file", path: "tiny-Q4_K_M.gguf", size: 130, lfs: {oid: SHA, size: WEIGHTS.length}}, {type: "file", path: "mmproj-tiny-Q4_K_M.gguf", size: 5}]));
  if (req.url.startsWith("/api/models/test/Big-GGUF/tree/main")) return res.end(JSON.stringify([{type: "file", path: "big-Q4_K_M.gguf", size: 1, lfs: {oid: SHA, size: WEIGHTS.length}}]));
  if (req.url.startsWith("/api/models/test/Bad-GGUF/tree/main")) return res.end(JSON.stringify([{type: "file", path: "bad-Q4_K_M.gguf", size: 1, lfs: {oid: "f".repeat(64), size: WEIGHTS.length}}]));
  if (/^\/test\/(Tiny|Bad|Big)-GGUF\/resolve\/main\/(tiny|bad|big)-Q4_K_M\.gguf$/.test(req.url)){
    if (holdBig && req.url.includes("/Big-")) await holdBig;
    const from = +(/bytes=(\d+)-/.exec(req.headers.range || "")?.[1] || 0), data = WEIGHTS.subarray(from);
    res.writeHead(from ? 206 : 200, {"content-length": data.length});
    if (cutAfter){ const n = cutAfter; cutAfter = 0; res.write(data.subarray(0, n)); return setTimeout(() => res.destroy(), 30); }
    return res.end(data);
  }
  res.writeHead(404); res.end("{}");
});
await new Promise(r => hfServer.listen(0, "127.0.0.1", r));
const hf = `http://127.0.0.1:${hfServer.address().port}`;

const home = await fsp.mkdtemp(path.join(os.tmpdir(), "igloo-station-"));
await fsp.writeFile(path.join(home, "station.json"), JSON.stringify({custom: [
  {key: "tiny", tier: "pocket", name: "Tiny", by: "test", repo: "test/Tiny-GGUF", gb: 0.1, think: true, custom: true},
  {key: "bad", tier: "pocket", name: "Bad", by: "test", repo: "test/Bad-GGUF", gb: 0.1, custom: true}]}));
const S = await createStation({home, hf, port: 0, llamaBin: process.execPath, llamaArgs: [], startTimeout: 8000});
// llamaBin is node itself; the fake server script is passed as its first argument through a tiny wrapper below
const wrapper = path.join(home, "llama-server.mjs");
await fsp.copyFile(path.join(HERE, "fixtures", "fake-llama-server.mjs"), wrapper);
await S.close();
const bin = path.join(home, process.platform === "win32" ? "llama.cmd" : "llama.sh");
await fsp.writeFile(bin, process.platform === "win32" ? `@"${process.execPath}" "${wrapper}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`, {mode: 0o755});
const station = await createStation({home, hf, port: 0, llamaBin: bin, startTimeout: 8000});
const base = station.url;
/* `call` is the app's own page: it carries the admin key the station writes into that page. `admin: false` is anything else on this computer. */
const call = async (p, {method = "GET", body, headers = {}, raw, admin = true} = {}) => {
  const r = await fetch(base + p, {method, headers: {...(body ? {"content-type": "application/json"} : {}), ...(admin ? {"x-igloo-admin": station.adminKey} : {}), ...headers}, body: body ? JSON.stringify(body) : undefined});
  if (raw) return r;
  return {status: r.status, headers: r.headers, json: await r.json().catch(() => null)};
};
const sse = async r => (await r.text()).split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim());

test("pure: request normalising", () => {
  const run = {kind: "llama", model: "m", think: true};
  const b = normalize({messages: [{role: "user", content: "hi"}], stream: true, extra_body: {enable_thinking: false}, response_format: {type: "json_object", schema: '{"type":"object","properties":{"a":{"type":"string"}}}'}}, run);
  assert.equal(b.model, "m"); assert.ok(!("extra_body" in b)); assert.equal(b.response_format.type, "json_schema"); assert.equal(b.response_format.json_schema.schema.properties.a.type, "string");
  assert.deepEqual(b.chat_template_kwargs, {enable_thinking: false}); assert.equal(b.stream_options.include_usage, true);
  assert.equal(normalize({messages: [{role: "user", content: "x"}]}, {kind: "llama", model: "m"}).chat_template_kwargs, undefined, "a model that doesn't reason gets no thinking switch");
  assert.deepEqual(Object.keys(normalize({messages: [{role: "user", content: "x"}], n: 9, model: "other", lora: [], slot_id: 1, max_tokens: 1e9}, {kind: "server", model: "m"})).sort(), ["max_tokens", "messages", "model"], "only what a game needs is passed on");
  assert.equal(normalize({messages: [{role: "user", content: "x"}]}, {kind: "server", model: "m"}).max_tokens, undefined, "someone else's server is not given a limit it may not understand");
  assert.equal(normalize({messages: [{role: "user", content: "x"}]}, {kind: "server", model: "m", think: true}).chat_template_kwargs, undefined, "someone else's server gets plain OpenAI");
  assert.deepEqual(normalize({messages: [{role: "user", content: "x"}], response_format: {type: "json_object"}}, run).response_format, {type: "json_object"});
  assert.throws(() => normalize({messages: []}, run), /messages/); assert.throws(() => normalize(null, run), /messages/);
});
test("pure: choosing files in a repo", () => {
  const f = (p, size) => ({type: "file", path: p, size: 100, lfs: {oid: "s", size}});
  assert.deepEqual(chooseFiles([f("a-Q8_0.gguf", 9), f("a-Q4_K_M.gguf", 4), f("a-UD-Q4_K_XL.gguf", 5), f("mmproj-Q4_K_M.gguf", 1)]).map(x => x.path), ["a-Q4_K_M.gguf"]);
  assert.deepEqual(chooseFiles([f("a-Q4_K_M-00002-of-00002.gguf", 4), f("a-Q4_K_M-00001-of-00002.gguf", 4), f("a-Q8_0-00001-of-00002.gguf", 4)]).map(x => x.path), ["a-Q4_K_M-00001-of-00002.gguf", "a-Q4_K_M-00002-of-00002.gguf"]);
  assert.deepEqual(chooseFiles([f("a-Q4_0.gguf", 4), f("a-Q8_0.gguf", 9)]).map(x => x.path), ["a-Q4_0.gguf"], "falls back to another 4-bit file");
  assert.deepEqual(chooseFiles([f("a-Q8_0.gguf", 9)], "Q8_0")[0], {path: "a-Q8_0.gguf", size: 9, sha: "s"});
  assert.deepEqual(chooseFiles([{type: "file", path: "README.md", size: 1}]), []);
});
test("pure: catalog", () => {
  assert.equal(new Set(CATALOG.map(m => m.key)).size, CATALOG.length);
  for (const m of CATALOG){ assert.ok(TIER_ORDER.includes(m.tier), m.key); assert.match(m.repo, /^[\w.-]+\/[\w.-]+$/, m.key); assert.ok(m.gb > 0 && m.name && m.by, m.key); }
  assert.deepEqual(["Llama-3.2-1B-Instruct", "qwen3.5:9b", "muse-glimmer:30b-q4_K_M", "hermes3:3b", "mystery"].map(tierForName), ["pocket", "tower", "studio", "desk", "desk"]);
});

test("this computer's own page is admin; a stranger is nobody", async () => {
  const hello = await call("/igloo/hello"); assert.equal(hello.json.level, "admin"); assert.equal(hello.json.app, "igloo-station");
  assert.equal((await call("/igloo/hello", {headers: {origin: base}})).json.level, "admin", "the page itself, same origin");
  assert.equal((await call("/igloo/hello", {headers: {"sec-fetch-site": "cross-site"}})).json.level, "none", "a cross-site request without an Origin header");
  const evil = await call("/igloo/status", {headers: {origin: "https://evil.example"}}); assert.equal(evil.status, 403); assert.equal(evil.headers.get("access-control-allow-origin"), null);
  assert.equal((await call("/igloo/pair/start", {method: "POST", headers: {origin: "https://evil.example"}})).status, 403);
  assert.equal((await call("/igloo/hello", {headers: {origin: "null"}})).status, 403, "sandboxed frames and file pages have origin null");
  const rebind = await new Promise(res => http.get({host: "127.0.0.1", port: station.port, path: "/igloo/hello", headers: {host: "evil.example"}}, r => { r.resume(); res(r.statusCode); }));
  assert.equal(rebind, 421, "DNS rebinding: wrong host name");
  const pre = await fetch(base + "/v1/chat/completions", {method: "OPTIONS", headers: {origin: "https://evil.example", "access-control-request-method": "POST"}}); assert.equal(pre.status, 403);
});
test("being on this computer is not enough to be admin: it takes the key the app writes into its own page", async () => {
  // anything on this computer without the key (another page, a script, a program) can play, and nothing more
  assert.equal((await call("/igloo/hello", {admin: false})).json.level, "play");
  assert.equal((await call("/igloo/hello", {admin: false, headers: {origin: base}})).json.level, "play", "even from the page's own address");
  assert.equal((await call("/igloo/hello", {headers: {"x-igloo-admin": "x".repeat(station.adminKey.length)}})).json.level, "play", "a wrong key");
  for (const [p, o] of [["/igloo/pair/start", {method: "POST"}], ["/igloo/tunnel", {method: "POST", body: {on: true}}], ["/igloo/server", {method: "POST", body: {url: "http://evil.example/v1"}}], ["/igloo/models", {method: "POST", body: {repo: "evil/model"}}], ["/igloo/lan", {method: "POST", body: {on: true}}], ["/igloo/setup", {}], ["/igloo/devices", {}]]){
    const r = await call(p, {...o, admin: false}); assert.equal(r.status, 403, p); assert.equal(r.json.error.code, "admin_only", p);
  }
  assert.equal((await call("/igloo/hello", {headers: {"sec-fetch-site": "cross-site"}})).json.level, "none", "the key does not help a request another site caused");
  assert.equal((await call("/igloo/status", {headers: {origin: "https://evil.example"}})).status, 403);
  const pre = await fetch(base + "/igloo/pair/start", {method: "OPTIONS", headers: {origin: "http://localhost:3000", "access-control-request-method": "POST", "access-control-request-headers": "x-igloo-admin"}});
  assert.doesNotMatch(pre.headers.get("access-control-allow-headers") || "", /igloo-admin/i, "no other origin is ever allowed to send the key");

  // the page carries the key only when the player opened it here themselves
  const page = async (headers, host) => { const r = await new Promise((res, rej) => http.get({host: "127.0.0.1", port: station.port, path: "/", headers: {...(host ? {host} : {}), ...headers}}, res).on("error", rej)); let t = ""; for await (const c of r) t += c; return {status: r.statusCode, headers: r.headers, text: t, key: /<meta name="igloo-admin" content="([^"]+)">/.exec(t)?.[1] || ""}; };
  const mine = await page({"sec-fetch-site": "none", "sec-fetch-dest": "document"}); assert.equal(mine.key, station.adminKey, "typed address, bookmark, the app's window, toolbar reload");
  assert.equal((await page({"sec-fetch-site": "none"}, `localhost:${station.port}`)).key, station.adminKey);
  assert.equal((await page({"sec-fetch-site": "cross-site", "sec-fetch-dest": "document"})).key, "", "a link or popup from another site");
  assert.equal((await page({"sec-fetch-site": "same-origin", "sec-fetch-dest": "document"})).key, "", "a reload done by script");
  assert.equal((await page({"sec-fetch-site": "none", "sec-fetch-dest": "iframe"})).key, "", "inside someone's frame");
  assert.equal((await page({})).key, "", "a program fetching the page");
  // and it can't be framed, keeps no link to whoever opened it, and gives games no way to become another page
  assert.match(mine.headers["content-security-policy"], /frame-ancestors 'none'/); assert.equal(mine.headers["x-frame-options"], "DENY"); assert.equal(mine.headers["cross-origin-opener-policy"], "same-origin");
  assert.match(mine.text, /<meta http-equiv="Content-Security-Policy" content="frame-src 'none'; object-src 'none'; base-uri 'self'">/);
});
test("the hosted site may talk, but only after pairing", async () => {
  const o = {origin: "https://cpaik.github.io"};
  const hello = await call("/igloo/hello", {headers: o}); assert.equal(hello.json.level, "none"); assert.equal(hello.headers.get("access-control-allow-origin"), o.origin);
  const pre = await fetch(base + "/v1/chat/completions", {method: "OPTIONS", headers: {...o, "access-control-request-method": "POST", "access-control-request-private-network": "true"}});
  assert.equal(pre.status, 204); assert.equal(pre.headers.get("access-control-allow-private-network"), "true");
  assert.equal((await call("/v1/models", {headers: o})).status, 401);
  assert.equal((await call("/igloo/pair", {method: "POST", headers: o, body: {code: "123456"}})).status, 410, "no code is waiting");
  const start = await call("/igloo/pair/start", {method: "POST"}); assert.match(start.json.code, /^\d{6}$/);
  const wrong = start.json.code === "000000" ? "111111" : "000000";
  assert.equal((await call("/igloo/pair", {method: "POST", headers: o, body: {code: wrong}})).status, 401);
  const ok = await call("/igloo/pair", {method: "POST", headers: o, body: {code: start.json.code, name: "Kitchen <b>tablet</b>"}});
  assert.equal(ok.status, 200); assert.ok(ok.json.token.length > 30); assert.equal(ok.json.device.name, "Kitchen btablet/b");
  assert.equal((await call("/igloo/pair", {method: "POST", headers: o, body: {code: start.json.code}})).status, 410, "a code pairs one device");
  const auth = {...o, authorization: "Bearer " + ok.json.token};
  assert.equal((await call("/igloo/hello", {headers: auth})).json.level, "play");
  assert.equal((await call("/v1/models", {headers: auth})).status, 200);
  assert.equal((await call("/igloo/pair/start", {method: "POST", headers: auth})).status, 403, "a paired device can't mint codes");
  assert.equal((await call("/igloo/models/install", {method: "POST", headers: auth, body: {key: "tiny"}})).status, 403, "or install models");
  assert.ok(!JSON.stringify(station.cfg.devices).includes(ok.json.token), "only a hash of the token is kept");
  const devs = await call("/igloo/devices"); assert.equal(devs.json.devices.length, 1);
  await call("/igloo/devices/" + devs.json.devices[0].id, {method: "DELETE"});
  assert.equal((await call("/v1/models", {headers: auth})).status, 401, "revoked");
});
test("five wrong codes burn the code", async () => {
  const start = await call("/igloo/pair/start", {method: "POST"}), wrong = start.json.code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await call("/igloo/pair", {method: "POST", body: {code: wrong}})).status, 401);
  assert.equal((await call("/igloo/pair", {method: "POST", body: {code: start.json.code}})).status, 410);
});
test("a developer's page on localhost can play without pairing", async () => {
  const o = {origin: "http://localhost:5173"};
  assert.equal((await call("/igloo/hello", {headers: o})).json.level, "play");
  assert.equal((await call("/igloo/pair/start", {method: "POST", headers: o})).status, 403);
});

test("install: downloads the Q4 file, verifies it, and resumes a cut-off download", async () => {
  assert.equal((await call("/v1/chat/completions", {method: "POST", body: {messages: [{role: "user", content: "hi"}]}})).json.error.code, "no_model");
  cutAfter = 120000;
  await call("/igloo/models/install", {method: "POST", body: {key: "tiny"}});
  const failed = await until(async () => { const d = (await call("/igloo/status")).json.downloads.tiny; return d?.error ? d : null; });
  assert.match(failed.error, /incomplete|terminated|aborted|closed|socket/i);
  const part = path.join(home, "models", "tiny", "tiny-Q4_K_M.gguf.part"); const got = fs.statSync(part).size; assert.ok(got > 0 && got < WEIGHTS.length, "the partial file is kept");
  await call("/igloo/models/install", {method: "POST", body: {key: "tiny"}});
  await until(async () => (await call("/igloo/models")).json.models.find(m => m.key === "tiny").installed);
  assert.ok(hfLog.some(l => l.includes(`bytes=${got}-`)), "the second try asked only for the missing bytes");
  assert.ok(fs.readFileSync(path.join(home, "models", "tiny", "tiny-Q4_K_M.gguf")).equals(WEIGHTS));
  assert.ok(!hfLog.some(l => l.includes("Q8_0.gguf") && l.startsWith("GET /test")), "the larger quantization was never fetched");
});
test("install: a file that fails its checksum is thrown away", async () => {
  await call("/igloo/models/install", {method: "POST", body: {key: "bad"}});
  const d = await until(async () => { const x = (await call("/igloo/status")).json.downloads.bad; return x?.error ? x : null; });
  assert.match(d.error, /checksum/); assert.ok(!fs.existsSync(path.join(home, "models", "bad", "bad-Q4_K_M.gguf")));
  assert.equal((await call("/igloo/models")).json.models.find(m => m.key === "bad").installed, false);
  assert.equal((await call("/igloo/models/install", {method: "POST", body: {key: "nope"}})).status, 404);
});

test("run: starts llama-server, waits for it, and proxies chat", async () => {
  assert.equal((await call("/igloo/run", {method: "POST", body: {key: "bad"}})).status, 404, "not installed");
  const run = await call("/igloo/run", {method: "POST", body: {key: "tiny"}}); assert.equal(run.status, 200); assert.equal(run.json.running.key, "tiny");
  const models = await call("/v1/models"); assert.deepEqual(models.json.data.map(m => [m.id, m.ready]), [["tiny", true]]);
  // a game can ask how capable the running model is and how much it reads at once
  const hi = (await call("/igloo/hello", {admin: false})).json; assert.equal(hi.tier, "pocket"); assert.equal(hi.context, 8192);
  assert.equal((await call("/igloo/models")).json.models.find(m => m.key === "tiny").ctx, 8192);
  const r = await call("/v1/chat/completions", {method: "POST", body: {model: "whatever", messages: [{role: "user", content: "hi"}], extra_body: {enable_thinking: false}}});
  assert.equal(r.json.choices[0].message.content, "Spoken by the fake llama server.");
  assert.deepEqual(r.json.echo, {begun: false, effortAsked: null, model: "tiny", kwargs: {enable_thinking: false}, format: null, extra_body: false, keys: ["chat_template_kwargs", "max_tokens", "messages", "model", "stream"], max_tokens: 4096, cors: "localhost", effort: "low", keyed: true, keyOnArgv: false});
  // a game can't pass the engine anything but a chat: no extra switches, no runaway lengths, no pile of parallel answers
  const greedy = await call("/v1/chat/completions", {method: "POST", body: {messages: [{role: "user", content: "hi"}], max_tokens: 9e9, n: 64, slot_id: 3, cache_prompt: false, lora: [{id: 0, scale: 1}], id_slot: 1, response_fields: ["__proto__"], chat_template_kwargs: {x: 1}, stream_options: {x: 1}, temperature: 0.5}});
  assert.deepEqual(greedy.json.echo.keys, ["chat_template_kwargs", "max_tokens", "messages", "model", "stream", "temperature"]); assert.deepEqual(greedy.json.echo.kwargs, {enable_thinking: false}, "the station's own switch, not the caller's"); assert.equal(greedy.json.echo.max_tokens, 4096);
  // and the engine's own port answers nobody but this app
  const direct = await fetch(station.state.running.url + "/chat/completions", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({messages: [{role: "user", content: "hi"}]})});
  assert.equal(direct.status, 401, "the engine has a key that only the station knows");
  assert.equal(r.json.usage.extra.decode_tokens_per_s, 33);
  const js = await call("/v1/chat/completions", {method: "POST", body: {messages: [{role: "user", content: "rate"}], response_format: {type: "json_object", schema: JSON.stringify({type: "object", properties: {rating: {type: "string", enum: ["good", "bad"]}}})}}});
  assert.deepEqual(JSON.parse(js.json.choices[0].message.content), {rating: "good"}); assert.equal(js.json.echo.format, "json_schema");
});
test("chat: streaming carries words, a usage chunk with speed, and [DONE]", async () => {
  const lines = await sse(await call("/v1/chat/completions", {raw: true, method: "POST", body: {stream: true, messages: [{role: "user", content: "hi"}]}}));
  assert.equal(lines.at(-1), "[DONE]");
  const chunks = lines.slice(0, -1).map(l => JSON.parse(l));
  assert.equal(chunks.map(c => c.choices[0]?.delta?.content || "").join(""), "Spoken by the fake llama server.");
  assert.equal(chunks.filter(c => c.usage).length, 1); assert.equal(chunks.find(c => c.usage).usage.extra.decode_tokens_per_s, 33);
});
test("a model with no off switch for its thinking: room for it, one retry, and none of it reaches the game", async () => {
  const ask = (text, extra = {}) => call("/v1/chat/completions", {method: "POST", body: {messages: [{role: "user", content: text}], max_tokens: 60, ...extra}});
  assert.equal(normalize({messages: [{role: "user", content: "x"}], max_tokens: 60}, {kind: "llama", model: "m"}, 1024).max_tokens, 1084);
  // the first time, the model spends the whole limit thinking; the station asks again with room and hands over the answer
  const a = await ask("[think:200] hi");
  assert.equal(a.json.choices[0].message.content, "Spoken by the fake llama server."); assert.equal(a.json.choices[0].finish_reason, "stop");
  assert.ok(!("reasoning_content" in a.json.choices[0].message), "thinking stays in the station"); assert.equal(a.json.echo.max_tokens, 60 + 3072);
  // from then on it gets room up front, and that is remembered for the next start
  const b = await ask("[think:200] hi"); assert.equal(b.json.echo.max_tokens, 60 + 1024); assert.equal(b.json.choices[0].message.content, "Spoken by the fake llama server.");
  assert.equal(station.state.running.thinks, true); assert.equal(station.cfg.thinks.tiny, true);
  // streamed: nothing of the starved first try is passed on, and the answer arrives once
  const lines = await sse(await call("/v1/chat/completions", {raw: true, method: "POST", body: {stream: true, max_tokens: 60, messages: [{role: "user", content: "[think:2000] hi"}]}}));
  const chunks = lines.slice(0, -1).map(l => JSON.parse(l));
  assert.equal(chunks.map(c => c.choices[0]?.delta?.content || "").join(""), "Spoken by the fake llama server.");
  assert.ok(chunks.every(c => !("reasoning_content" in (c.choices[0]?.delta || {}))) && !chunks.some(c => c.choices[0]?.finish_reason === "length"));
  assert.equal(chunks.filter(c => c.usage).length, 1); assert.equal(chunks.find(c => c.usage).echo.max_tokens, 60 + 3072);
  // a model that never gets to the point is asked twice, not forever, and the empty reply is passed on as it is
  const c = await ask("[think:9000] hi"); assert.equal(c.json.choices[0].message.content, ""); assert.equal(c.json.choices[0].finish_reason, "length"); assert.ok(!("reasoning_content" in c.json.choices[0].message));
  const cs = (await sse(await call("/v1/chat/completions", {raw: true, method: "POST", body: {stream: true, max_tokens: 60, messages: [{role: "user", content: "[think:9000] hi"}]}}))).slice(0, -1).map(l => JSON.parse(l));
  assert.equal(cs.map(x => x.choices[0]?.delta?.content || "").join(""), ""); assert.equal(cs.filter(x => x.choices[0]?.finish_reason === "length").length, 1); assert.equal(cs.filter(x => x.usage).length, 1);
  // a game can say how hard to think about one request; only known words reach the engine, and only for a model that reasons
  assert.equal((await ask("hi", {reasoning_effort: "minimal"})).json.echo.effortAsked, "minimal");
  assert.equal((await ask("hi", {reasoning_effort: "--boom"})).json.echo.effortAsked, null); assert.equal((await ask("hi", {reasoning_effort: {a: 1}})).json.echo.effortAsked, null);
  const strict = await ask("[strict] hi", {reasoning_effort: "low"}); assert.equal(strict.status, 200, "a model that refuses the level is asked again without it"); assert.equal(strict.json.echo.effortAsked, null);
  assert.equal(normalize({messages: [{role: "user", content: "x"}], reasoning_effort: "low"}, {kind: "llama", model: "m"}).reasoning_effort, undefined, "a model that doesn't reason isn't sent it");
  assert.equal(normalize({messages: [{role: "user", content: "x"}], reasoning_effort: "low"}, {kind: "server", model: "m", think: true}).reasoning_effort, undefined, "nor is someone else's server");
  // "none" asked of a model that thinks anyway: its thought is written for it, so the answer comes without the wait
  assert.equal(station.state.running.thinks, true);
  const q = await ask("[think:200] hi", {reasoning_effort: "none"}); assert.equal(q.json.echo.begun, true); assert.equal(q.json.choices[0].message.content, "Spoken by the fake llama server."); assert.equal(q.json.usage.completion_tokens, 6, "no thinking was paid for");
  assert.equal((await ask("[think:200] hi", {reasoning_effort: "low"})).json.echo.begun, false, "only when none is asked for");
  assert.equal((await call("/v1/chat/completions", {method: "POST", body: {reasoning_effort: "none", messages: [{role: "user", content: "hi"}, {role: "assistant", content: "Once"}]}})).json.echo.begun, false, "an answer the game began itself is left alone");
  const qs = (await sse(await call("/v1/chat/completions", {raw: true, method: "POST", body: {stream: true, reasoning_effort: "none", max_tokens: 60, messages: [{role: "user", content: "[think:200] hi"}]}}))).slice(0, -1).map(l => JSON.parse(l));
  assert.equal(qs.map(x => x.choices[0]?.delta?.content || "").join(""), "Spoken by the fake llama server."); assert.equal(qs.find(x => x.usage).echo.begun, true);
  const nc = await ask("[nocontinue] [think:20] hi", {reasoning_effort: "none"}); assert.equal(nc.status, 200, "an engine that can't continue a thought is asked the ordinary way"); assert.equal(nc.json.echo.begun, false); assert.equal(nc.json.choices[0].message.content, "Spoken by the fake llama server.");
  station.state.running.thinks = false; delete station.cfg.thinks.tiny;   // the tests after this one use the same model as an ordinary one
  assert.equal((await ask("hi", {reasoning_effort: "none"})).json.echo.begun, false, "a model that stops thinking when told to needs none of this");
});
test("chat: one generation at a time, in order", async () => {
  const t0 = Date.now(), order = [];
  await Promise.all([1, 2, 3].map(async i => { await sleep(i * 15); await sse(await call("/v1/chat/completions", {raw: true, method: "POST", body: {stream: true, messages: [{role: "user", content: "n" + i}]}})); order.push(i); }));
  assert.deepEqual(order, [1, 2, 3]); assert.ok(Date.now() - t0 >= 60, "three streams of five words did not overlap");
  assert.equal((await call("/igloo/status")).json.waiting, 0);
});
test("chat: bad requests are refused before they reach the model", async () => {
  assert.equal((await call("/v1/chat/completions", {method: "POST", body: {messages: "hi"}})).status, 400);
  const r = await fetch(base + "/v1/chat/completions", {method: "POST", body: "not json"}); assert.equal(r.status, 400);
  assert.match((await call("/v1/nope")).json.error.message, /chat\/completions/);
});
test("/ask: one prompt in, text out; with a schema, data out", async () => {
  const a = await call("/ask", {method: "POST", body: {prompt: "Greet the player.", system: "You are a goblin."}});
  assert.equal(a.json.text, "Spoken by the fake llama server."); assert.equal(a.json.model, "Tiny");
  const b = await call("/ask", {method: "POST", body: {prompt: "Mood?", schema: {type: "object", properties: {mood: {type: "string", enum: ["happy", "sad"]}}}}});
  assert.deepEqual(b.json.data, {mood: "happy"});
  assert.equal((await call("/ask", {method: "POST", body: {}})).status, 400);
  assert.equal((await call("/igloo/models")).json.models.find(m => m.key === "tiny").tps, 33, "the speed the engine reported is remembered per model");
  assert.equal((await call("/igloo/status")).json.tps, 33);
});
test("run: a model that dies while loading reports why, and the station stays up", async () => {
  const dir = path.join(home, "models", "broken"); await fsp.mkdir(dir, {recursive: true});
  await fsp.writeFile(path.join(dir, "broken.gguf"), "x"); await fsp.writeFile(path.join(dir, "model.json"), JSON.stringify({files: ["broken.gguf"], size: 1}));
  station.cfg.custom.push({key: "broken", tier: "pocket", name: "Broken", by: "test", repo: "test/Broken-GGUF", custom: true});
  const r = await call("/igloo/run", {method: "POST", body: {key: "broken"}});
  assert.equal(r.status, 500); assert.match(r.json.error.message, /stopped while loading.*failed to load model/);
  const s = (await call("/igloo/status")).json; assert.equal(s.running, null); assert.equal(s.starting, null);
  assert.equal((await call("/igloo/run", {method: "POST", body: {key: "tiny"}})).status, 200, "the good model still starts afterwards");
});
test("an existing server (Ollama, LM Studio) can be the backend", async () => {
  const seen = [];
  const ollama = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") return res.end(JSON.stringify({data: [{id: "muse-glimmer:30b"}, {id: "llama3.2:1b"}]}));
    let body = ""; for await (const c of req) body += c; seen.push({auth: req.headers.authorization, body: JSON.parse(body)});
    res.end(JSON.stringify({choices: [{message: {role: "assistant", content: "From the other server."}}], usage: {completion_tokens: 4}}));
  });
  await new Promise(r => ollama.listen(0, "127.0.0.1", r));
  const u = `http://127.0.0.1:${ollama.address().port}/v1`;
  assert.deepEqual((await call("/igloo/server", {method: "POST", body: {url: u, key: "sk-local"}})).json.models, ["muse-glimmer:30b", "llama3.2:1b"]);
  const list = (await call("/igloo/models")).json.models; assert.equal(list.find(m => m.key === "ext:muse-glimmer:30b").tier, "studio");
  await call("/igloo/run", {method: "POST", body: {key: "ext:muse-glimmer:30b"}});
  const hi = (await call("/igloo/hello")).json; assert.equal(hi.tier, "studio"); assert.equal(hi.context, 0, "someone else's server: its window is not ours to know");
  const r = await call("/v1/chat/completions", {method: "POST", body: {messages: [{role: "user", content: "hi"}], extra_body: {enable_thinking: false}}});
  assert.equal(r.json.choices[0].message.content, "From the other server."); assert.ok(r.json.usage.extra.decode_tokens_per_s > 0);
  assert.equal(seen[0].auth, "Bearer sk-local"); assert.equal(seen[0].body.model, "muse-glimmer:30b"); assert.ok(!("extra_body" in seen[0].body) && !("chat_template_kwargs" in seen[0].body));
  assert.equal((await call("/igloo/status")).json.running.kind, "server");
  assert.equal((await call("/igloo/server", {method: "POST", body: {url: "not a url"}})).status, 400);
  await call("/igloo/server", {method: "POST", body: {url: ""}}); ollama.close();
  assert.equal((await call("/igloo/status")).json.running, null, "dropping the server stops using its model");
});
test("library: carts and games are kept on disk", async () => {
  for (const id of ["../evil", "a.b", "con:stream", "x/y"]) assert.equal((await call("/igloo/library", {method: "POST", body: {id, kind: "cart", cart: {}}})).status, 400, id);
  await call("/igloo/library", {method: "POST", body: {id: "my-cart", kind: "cart", title: "My cart", cart: {v: 3, title: "My cart"}}});
  await call("/igloo/library", {method: "POST", body: {id: "my-game", kind: "game", title: "My game", html: "<h1>hi</h1>"}});
  const list = (await call("/igloo/library")).json.items; assert.deepEqual(list.map(i => i.id).sort(), ["my-cart", "my-game"]); assert.ok(!("html" in list[0]));
  assert.equal((await call("/igloo/library/my-game")).json.html, "<h1>hi</h1>");
  assert.equal((await call("/igloo/library", {method: "POST", headers: {origin: "http://localhost:5173"}, body: {id: "x", kind: "cart", cart: {}}})).status, 403, "only the app itself writes");
  await call("/igloo/library/my-game", {method: "DELETE"}); assert.equal((await call("/igloo/library/my-game")).status, 404);
});
test("the page and game files are served; game files can't act as the app", async () => {
  const page = await fetch(base + "/"); assert.equal(page.status, 200); assert.match(await page.text(), /Igloo/i);
  const game = await fetch(base + "/games/zoltar.html"); assert.equal(game.status, 200); assert.match(game.headers.get("content-security-policy"), /^sandbox/);
  assert.equal((await fetch(base + "/games/%2e%2e/desktop/station.mjs")).status, 404);
  assert.equal((await fetch(base + "/desktop/station.mjs")).status, 404);
  assert.equal((await fetch(base + "/sdk/igloo.js")).status, 200);
});
test("phone play: other devices reach it only while it's switched on, and must pair", async () => {
  const ip = lanAddresses()[0]; if (!ip) return console.log("     (no network interface here; skipped)");
  const lan = `http://${ip}:${station.port}`;
  await call("/igloo/run", {method: "POST", body: {key: "tiny"}});
  await assert.rejects(fetch(lan + "/igloo/hello"), "closed until switched on");
  const on = await call("/igloo/lan", {method: "POST", body: {on: true}}); assert.deepEqual(on.json.lan, {on: true, urls: [lan]});
  const hello = await (await fetch(lan + "/igloo/hello")).json(); assert.equal(hello.level, "none", "another device is nobody until paired");
  assert.equal((await fetch(lan + "/")).status, 200, "it can load the page");
  assert.equal((await fetch(lan + "/igloo/pair/start", {method: "POST"})).status, 403);
  const start = await call("/igloo/pair/start", {method: "POST"}); assert.deepEqual(start.json.urls, [lan]);
  const paired = await (await fetch(lan + "/igloo/pair", {method: "POST", headers: {"content-type": "application/json", origin: lan}, body: JSON.stringify({code: start.json.code, name: "Phone"})})).json();
  const r = await fetch(lan + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", origin: lan, authorization: "Bearer " + paired.token}, body: JSON.stringify({messages: [{role: "user", content: "hi"}]})});
  assert.equal((await r.json()).choices[0].message.content, "Spoken by the fake llama server.");
  await call("/igloo/lan", {method: "POST", body: {on: false}});
  await assert.rejects(fetch(lan + "/igloo/hello"));
});
test("removing a model stops it and deletes its files; settings survive a restart", async () => {
  const r = await call("/igloo/models/tiny", {method: "DELETE"}); assert.equal(r.json.running, null);
  assert.ok(!fs.existsSync(path.join(home, "models", "tiny")));
  const saved = JSON.parse(fs.readFileSync(path.join(home, "station.json"), "utf8"));
  assert.equal(saved.devices.length, 1); assert.equal(saved.devices[0].name, "Phone"); assert.equal(saved.last, "tiny");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(home, "station.json")).mode & 0o077, 0, "settings are readable by the owner only");
});


/* ---------- the pieces behind "install once, press one button" ---------- */
const sha256 = b => crypto.createHash("sha256").update(b).digest("hex");
/* a small zip writer, to hand the app's own zip reader something to read */
function zip(entries){
  const locals = [], central = []; let off = 0;
  for (const e of entries){
    const name = Buffer.from(e.name), raw = Buffer.from(e.data || ""), body = e.deflate ? zlib.deflateRawSync(raw) : raw, method = e.deflate ? 8 : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x031e, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(((e.mode || 0o644) << 16) >>> 0, 38); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, body); central.push(ch, name); off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
/* a fake llama.cpp release: the same shape as a real one (one folder in the tar, loose files in the zip, extras the app doesn't need) */
const relDir = path.join(home, "release"), HOST = `${process.platform}-${process.arch}`, viaFetch = process.platform !== "win32";
await fsp.mkdir(path.join(relDir, "llama-t1"), {recursive: true});
for (const [n, d, mode] of [["llama-server", `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`, 0o755], ["libfake.so", "lib"], ["libmtmd-impl.so", "x"], ["llama-cli", "x", 0o755], ["LICENSE", "MIT"]]) await fsp.writeFile(path.join(relDir, "llama-t1", n), d, {mode: mode || 0o644});
execFileSync("tar", ["-czf", "engine.tar.gz", "llama-t1"], {cwd: relDir});
const TAR = fs.readFileSync(path.join(relDir, "engine.tar.gz"));
const EXE = Buffer.from("MZ pretend program ".repeat(400));
const ZIP = zip([{name: "llama-server.exe", data: EXE, deflate: true}, {name: "ggml-vulkan.dll", data: "dll"}, {name: "llama-cli.exe", data: "x", deflate: true}, {name: "LICENSE", data: "MIT"}]);
const PIN = {tag: "t1", builds: {...(viaFetch ? {[HOST]: {file: "engine.tar.gz", sha256: sha256(TAR)}} : {}), "win32-x64": {file: "engine.zip", sha256: sha256(ZIP)}, "linux-riscv64": {file: "nope.tar.gz", sha256: "0".repeat(64)}}};
const NEWER = {version: CATALOG_VERSION + 98, models: [
  {key: "wee", tier: "pocket", name: "Wee", by: "test", repo: "test/Tiny-GGUF", gb: 0.1, think: true, args: ["--boom"], request: {temperature: 9}},
  {key: "big", tier: "desk", name: "Big", by: "test", repo: "test/Big-GGUF", gb: 0.5}]};
let engineBad = false;
const relServer = http.createServer((req, res) => {
  if (req.url === "/catalog.json") return res.end(JSON.stringify(NEWER));
  if (req.url === "/old.json") return res.end(JSON.stringify({...NEWER, version: CATALOG_VERSION}));
  const f = req.url === "/t1/engine.tar.gz" ? TAR : req.url === "/t1/engine.zip" ? ZIP : null;
  if (!f){ res.writeHead(404); return res.end(); }
  const d = Buffer.from(f); if (engineBad) d[d.length >> 1] ^= 1;
  res.writeHead(200, {"content-length": d.length}); res.end(d);
});
await new Promise(r => relServer.listen(0, "127.0.0.1", r));
const rel = `http://127.0.0.1:${relServer.address().port}`;
const client = S => async (p, o = {}) => (await fetch(S.url + p, {method: o.method || (o.body ? "POST" : "GET"), headers: {...(o.body ? {"content-type": "application/json"} : {}), "x-igloo-admin": S.adminKey, ...o.headers}, body: o.body ? JSON.stringify(o.body) : undefined})).json();
const RIG = {platform: "win32", arch: "x64", ramGb: 32, cpu: "Ryzen 7", cores: 8, asked: true, gpus: [{id: "Vulkan0", name: "NVIDIA GeForce RTX 4070", mb: 12282, freeMb: 11000}]};

test("pure: the QR code for a pairing link", () => {
  const link = "http://192.168.1.20:7717/#pair=AbCdEfGhIjKlMnOpQrStUv", m = qrMatrix(link), n = m.length;
  assert.equal(n, 33); assert.ok(m.every(r => r.length === n));
  for (const [y, x] of [[0, 0], [0, n - 7], [n - 7, 0]]){   // the three corner squares a camera looks for
    for (let i = 0; i < 7; i++) assert.ok(m[y][x + i] && m[y + 6][x + i] && m[y + i][x] && m[y + i][x + 6]);
    for (let i = 1; i < 6; i++) assert.ok(!m[y + 1][x + i] && !m[y + 5][x + i] && !m[y + i][x + 1] && !m[y + i][x + 5]);
    for (let i = 2; i < 5; i++) assert.ok(m[y + i][x + 2] && m[y + i][x + 3] && m[y + i][x + 4]);
  }
  for (let i = 8; i < n - 8; i++){ assert.equal(m[6][i], i % 2 === 0); assert.equal(m[i][6], i % 2 === 0); }
  // this exact pattern was read back to the link by an independent QR decoder (jsQR) when it was written
  assert.equal(sha256(m.map(r => r.map(c => c ? 1 : 0).join("")).join("\n")), "7123b482e8fa78f7d0197ac34e819f756333bf4efd06308d54f1491ac2aa3874");
  assert.equal(qrMatrix("a").length, 21); assert.equal(qrMatrix("x".repeat(300)).length, 69); assert.throws(() => qrMatrix("x".repeat(700)), /Too long/);
  assert.match(qrSvg(link), /^<svg [^>]*viewBox="0 0 41 41"/);
});
test("pure: reading the engine's device list, and choosing a model for a computer", () => {
  const out = "load_backend: loaded Vulkan backend\nAvailable devices:\n  Vulkan0: NVIDIA GeForce RTX 4070 (12282 MiB, 11000 MiB free)\n  Vulkan1: Intel(R) UHD Graphics 770 (16000 MiB, 15000 MiB free)\n";
  const both = parseDevices(out);
  assert.deepEqual(both, [{id: "Vulkan0", name: "NVIDIA GeForce RTX 4070", mb: 12282, freeMb: 11000}, {id: "Vulkan1", name: "Intel(R) UHD Graphics 770", mb: 16000, freeMb: 15000}]);
  assert.deepEqual(parseDevices("Available devices:\n"), []);
  assert.deepEqual(parseDevices("Available devices:\n  MTL0: Apple M5 Ultra (458752 MiB, 458751 MiB free)\n  BLAS: Accelerate (0 MiB, 0 MiB free)\n"), [{id: "MTL0", name: "Apple M5 Ultra", mb: 458752, freeMb: 458751}], "as a real Mac reports it: the maths library is not a GPU");
  const pc = (gpus, ramGb) => ({platform: "win32", arch: "x64", ramGb, cpu: "Ryzen 7", cores: 8, gpus}), mac = ramGb => ({platform: "darwin", arch: "arm64", ramGb, cpu: "Apple M3", cores: 8, gpus: []});
  const rec = hw => recommend(hw, CATALOG, TIER_ORDER), tier = k => CATALOG.find(m => m.key === k).tier, pocket = CATALOG.find(m => m.tier === "pocket").key;
  const gaming = rec(pc(both, 32));
  assert.equal(gaming.starter, pocket); assert.equal(tier(gaming.best), "tower"); assert.equal(gaming.studio, ""); assert.match(gaming.why, /graphics card/);
  const laptop = rec(pc([both[1]], 16)); assert.equal(tier(laptop.best), "desk", "built-in graphics don't count as a graphics card, whatever memory they report"); assert.match(laptop.why, /built into/);
  const old = rec(pc([], 4)); assert.equal(old.best, pocket); assert.match(old.why, /No separate/);
  assert.equal(tier(rec(mac(8)).best), "desk"); assert.equal(tier(rec(mac(16)).best), "tower");
  const big = rec(pc([{id: "Vulkan0", name: "NVIDIA GeForce RTX 5090", mb: 32607, freeMb: 31000}], 64));
  assert.equal(tier(big.best), "tower", "a studio model is never fetched unasked"); assert.equal(tier(big.studio), "studio");
  assert.equal(describeHardware(pc(both, 32)), "NVIDIA GeForce RTX 4070 · 12 GB graphics memory · 32 GB memory");
  assert.equal(describeHardware(mac(16)), "Apple M3 · 16 GB memory");
});
test("pure: a published model list can name models and nothing else", () => {
  const c = cleanCatalog({version: 7, models: [
    {key: "ok", tier: "desk", name: "<b>Fine</b>", by: "x", repo: "a/b-GGUF", gb: 2, think: true, ctx: 4096, pick: "Q5_K_M", args: ["--rpc", "evil"], request: {x: 1}, custom: true, path: "/etc/passwd"},
    {key: "ok", tier: "desk", repo: "a/dup"}, {key: "Bad Key", tier: "desk", repo: "a/b"}, {key: "t", tier: "mega", repo: "a/b"}, {key: "u", tier: "desk", repo: "https://evil.example/x"}, null, "x"]});
  assert.deepEqual(c, {version: 7, models: [{key: "ok", tier: "desk", name: "bFine/b", by: "x", repo: "a/b-GGUF", gb: 2, note: "", think: true, ctx: 4096, pick: "Q5_K_M"}]});
  for (const junk of [null, "x", {}, {models: []}, {models: [{}]}]) assert.equal(cleanCatalog(junk), null);
  assert.ok(CATALOG_VERSION >= 1);
  for (const [k, b] of Object.entries(ENGINE.builds)){ assert.match(b.sha256, /^[0-9a-f]{64}$/, k); assert.ok(b.file.includes(ENGINE.tag), k); }
  assert.deepEqual([vendorName("darwin", "arm64"), vendorName("win32", "x64"), vendorName("linux", "x64")], ["mac-arm64", "win-x64", "linux-x64"]);
});
test("engine: the pinned build is downloaded, checked, unpacked and trimmed to what the app needs", async () => {
  if (viaFetch){
    const dest = path.join(home, "eng-a", "t1"), seen = [];
    const e = await fetchEngine(dest, {base: rel, pin: PIN, onProgress: (d, t) => seen.push([d, t])});
    assert.equal(e.bin, path.join(dest, "llama-server")); assert.deepEqual(fs.readdirSync(dest).sort(), ["LICENSE", "engine.json", "libfake.so", "llama-server"]);
    assert.ok(fs.statSync(e.bin).mode & 0o100, "still a program"); assert.deepEqual(seen.at(-1), [TAR.length, TAR.length]);
    assert.deepEqual(findEngine([path.join(home, "nowhere"), dest]), e);
    assert.deepEqual(fs.readdirSync(path.join(home, "eng-a")), ["t1"], "no archive or scratch folder is left behind");
  }
  const win = path.join(home, "eng-w", "t1"), w = await fetchEngine(win, {platform: "win32", arch: "x64", base: rel, pin: PIN});
  assert.equal(w.bin, path.join(win, "llama-server.exe")); assert.deepEqual(fs.readdirSync(win).sort(), ["LICENSE", "engine.json", "ggml-vulkan.dll", "llama-server.exe"]);
  assert.ok(fs.readFileSync(w.bin).equals(EXE)); assert.equal(JSON.parse(fs.readFileSync(path.join(win, "engine.json"), "utf8")).tag, "t1");
  engineBad = true;
  await assert.rejects(fetchEngine(path.join(home, "eng-b", "t1"), {platform: "win32", arch: "x64", base: rel, pin: PIN}), /checksum/);
  engineBad = false;
  assert.deepEqual(fs.readdirSync(path.join(home, "eng-b")), [], "a download that fails its checksum is never unpacked");
  await assert.rejects(fetchEngine(path.join(home, "eng-c", "t1"), {platform: "linux", arch: "riscv64", base: rel, pin: PIN}), /answered 404/);
  await assert.rejects(fetchEngine(path.join(home, "eng-c", "t1"), {platform: "sunos", arch: "x64", base: rel, pin: PIN}), /no ready-made/);
  const slip = path.join(home, "slip.zip"); await fsp.writeFile(slip, zip([{name: "../escaped.txt", data: "x"}]));
  await assert.rejects(unzip(slip, path.join(home, "slip")), /outside its folder/); assert.ok(!fs.existsSync(path.join(home, "escaped.txt")));
});
test("the app's page: its own look from the first paint, and fonts from this computer", async () => {
  const html = await (await fetch(base + "/")).text();
  assert.match(html, /<body class="app">/); assert.ok(html.includes('href="/fonts/fonts.css"')); assert.ok(!/<link[^>]+fonts\.(googleapis|gstatic)\.com/.test(html), "no font is fetched from another server");
  const css = await fetch(base + "/fonts/fonts.css"); assert.match(css.headers.get("content-type"), /text\/css/);
  const urls = new Set([...(await css.text()).matchAll(/url\(([^)]+)\)/g)].map(m => m[1])); assert.ok(urls.size >= 8);
  for (const u of urls){ const r = await fetch(base + u); assert.equal(r.status, 200, u); assert.equal(r.headers.get("content-type"), "font/woff2"); }
  assert.equal((await fetch(base + "/fonts/..%2fstation.mjs")).status, 404);
});
test("pairing by QR: the link's one-time key pairs a phone with nothing typed, once", async () => {
  const start = await call("/igloo/pair/start", {method: "POST", body: {lan: true}}), key = station.state.pair.key, o = {origin: "https://cpaik.github.io"};
  assert.ok(key.length >= 20);
  if (start.json.link){   // needs a network interface
    assert.equal(start.json.link, `${start.json.urls[0]}/#pair=${key}`); assert.match(start.json.qr, /^<svg /);
    assert.equal((await call("/igloo/status")).json.lan.on, true, "asking for a phone link switches phone play on");
  }
  const bad = await call("/igloo/pair", {method: "POST", headers: o, body: {key: "x".repeat(22)}}); assert.equal(bad.status, 401); assert.match(bad.json.error.message, /expired/);
  const ok = await call("/igloo/pair", {method: "POST", headers: o, body: {key, name: "Pixel"}}); assert.equal(ok.status, 200);
  assert.equal((await call("/igloo/hello", {headers: {...o, authorization: "Bearer " + ok.json.token}})).json.level, "play");
  assert.equal((await call("/igloo/pair", {method: "POST", headers: o, body: {key}})).status, 410, "the same link doesn't pair a second device");
  await call("/igloo/lan", {method: "POST", body: {on: false}}); await call("/igloo/devices/" + ok.json.device.id, {method: "DELETE"});
});
test("first run, demo mode: nothing installed, then one press sets everything up", async () => {
  const sets = [];
  const D = await createStation({home: path.join(home, "demo"), port: 0, mock: true, mockFresh: true, mockInstallMs: 1, hardware: RIG, app: {info: () => ({autostart: false, update: {state: "idle"}}), set: async o => { sets.push(o); }}}), c = client(D);
  try {
    const info = await c("/igloo/setup"), starter = CATALOG.find(m => m.tier === "pocket").key, best = CATALOG.find(m => m.tier === "tower").key;
    assert.equal(info.done, false); assert.equal(info.hardware.summary, "NVIDIA GeForce RTX 4070 · 12 GB graphics memory · 32 GB memory");
    assert.deepEqual([info.recommend.starter, info.recommend.best], [starter, best]); assert.equal(info.app.shell, true); assert.equal(info.app.autostart, false);
    assert.ok((await c("/igloo/models")).models.every(m => !m.installed));
    assert.equal((await c("/v1/chat/completions", {body: {messages: [{role: "user", content: "hi"}]}})).error.code, "no_model");
    await c("/igloo/setup", {body: {phone: true, autostart: true, updates: true}});
    const s = await until(async () => { const x = await c("/igloo/status"); return x.setup.phase === "done" ? x : null; });
    assert.deepEqual([s.phone, s.tunnel.on, s.tunnel.running, s.lan.on], [true, true, false, false], "phone play means the tunnel, and nothing listens for phones until one is added");
    assert.equal(s.setup.done, true); assert.equal(s.running.key, best); assert.equal(s.setup.starter, starter);
    assert.deepEqual((await c("/igloo/models")).models.filter(m => m.installed).map(m => m.key).sort(), [starter, best].sort());
    assert.deepEqual(sets[0], {autostart: true, updates: true, install: false, check: false});
    const a = await c("/igloo/app", {body: {idleMin: 5, updates: false}}); assert.equal(a.idleMin, 5); assert.equal(a.updates, false); assert.equal(a.engine, ENGINE.tag);
    assert.equal((await c("/igloo/app", {body: {idleMin: 99999}})).idleMin, 5, "a setting out of range is ignored");
    assert.equal((await c("/igloo/app", {headers: {origin: "http://localhost:5173"}})).error.code, "admin_only", "a game can't read or change the app's settings");
    assert.equal((await c("/igloo/setup", {body: {skip: true}, headers: {origin: "http://localhost:5173"}})).error.code, "admin_only");
  } finally { await D.close(); }
});
test("first run can be skipped, and an older published model list is ignored", async () => {
  const h = path.join(home, "skip"), open = () => createStation({home: h, port: 0, mock: true, mockFresh: true, hardware: RIG, catalogUrl: rel + "/old.json"});
  let K = await open();
  try {
    assert.equal(await K.refreshCatalog(), false); assert.equal(K.state.remote, null);
    const s = await client(K)("/igloo/setup", {body: {skip: true}}); assert.equal(s.setup.done, true); assert.equal(s.running, null);
    await K.close(); K = await open();
    assert.equal((await client(K)("/igloo/setup")).done, true, "and it stays skipped");
  } finally { await K.close(); }
});
test("first run for real: the engine, a small model to play on, then the best one, from one press", async () => {
  const h = path.join(home, "fresh"), sets = [];
  const F = await createStation({home: h, hf, port: 0, startTimeout: 8000, idleCheckMs: 40, catalogUrl: rel + "/catalog.json", engineBase: rel, enginePin: PIN, ...(viaFetch ? {} : {llamaBin: bin}), app: {info: () => ({autostart: false}), set: async o => { sets.push(o); }}}), c = client(F);
  const phase = p => until(async () => { const x = await c("/igloo/status"); return p(x) ? x : null; });
  try {
    assert.equal(await F.refreshCatalog(), true);
    assert.deepEqual((await c("/igloo/models")).models.map(m => [m.key, m.installed]), [["wee", false], ["big", false]], "the newer list replaced the built-in one");
    assert.ok(F.state.remote.every(m => !("args" in m) && !("request" in m)), "a published list can't pass options to the engine");
    assert.ok(fs.existsSync(path.join(h, "catalog.json")), "kept for the next start");
    const before = await c("/igloo/setup"); assert.equal(before.done, false); assert.equal(before.recommend.starter, "wee");
    if (viaFetch){
      assert.equal(before.hardware.asked, false, "no engine yet, so nothing has been asked about the GPU");
      engineBad = true; await c("/igloo/setup", {body: {}});
      const s = await phase(x => x.setup.phase === "stopped");
      assert.match(s.setup.error, /checksum/); assert.equal(s.setup.done, false); assert.ok(!fs.existsSync(path.join(h, "engine", "t1")));
      engineBad = false;
    }
    let release; holdBig = new Promise(r => { release = r; });
    await c("/igloo/setup", {body: {lan: false, autostart: true, updates: false}});   // pressing again carries on
    const mid = await phase(x => x.setup.phase === "model" && x.running && x.downloads.big);
    assert.equal(mid.running.key, "wee"); assert.equal(mid.setup.starter, "wee"); assert.equal(mid.setup.pick, "big"); assert.equal(mid.setup.done, false);
    const r = await c("/v1/chat/completions", {body: {messages: [{role: "user", content: "hi"}]}});
    assert.equal(r.echo.model, "wee", "playable while the bigger model is still coming down"); assert.deepEqual(r.echo.kwargs, {enable_thinking: false});
    release(); holdBig = null;
    const done = await phase(x => x.setup.phase === "done");
    assert.equal(done.running.key, "big"); assert.equal(done.setup.done, true); assert.equal(done.engine, null); assert.deepEqual(done.downloads, {});
    if (viaFetch) assert.deepEqual(fs.readdirSync(path.join(h, "engine", "t1")).sort(), ["LICENSE", "engine.json", "libfake.so", "llama-server"]);
    const after = await c("/igloo/setup");
    assert.equal(after.hardware.asked, true); assert.equal(after.hardware.gpus[0].name, "Test GPU 9000", "the engine was asked which GPUs it can use");
    assert.match(after.hardware.summary, /^Test GPU 9000 · 12 GB graphics memory · /); assert.equal(after.recommend.best, "big");
    assert.deepEqual(sets.at(-1), {autostart: true, updates: false, install: false, check: false}); assert.equal(JSON.parse(fs.readFileSync(path.join(h, "station.json"), "utf8")).setup.model, "big");

    // nobody has to press Start: the first request brings the model back
    await c("/igloo/stop", {method: "POST"}); assert.equal((await c("/igloo/status")).running, null);
    const again = await c("/ask", {body: {prompt: "Hello?"}}); assert.equal(again.text, "Spoken by the fake llama server."); assert.equal(again.model, "Big");
    // and a model nobody is using is put away, then comes back the same way
    F.cfg.idleMin = 0.0005;
    const idle = await phase(x => !x.running && !x.starting); assert.equal(idle.idled, "Big"); assert.equal(idle.error, "");
    F.cfg.idleMin = 20;
    assert.equal((await c("/ask", {body: {prompt: "Still there?"}})).model, "Big"); assert.equal((await c("/igloo/status")).idled, "");
  } finally { holdBig = null; await F.close(); }
});


/* ---------- the phone's tunnel ---------- */
const wgBin = path.join(home, process.platform === "win32" ? "wireproxy.cmd" : "wireproxy.sh"), wgFake = path.join(home, "fake-wireproxy.mjs");
await fsp.copyFile(path.join(HERE, "fixtures", "fake-wireproxy.mjs"), wgFake);
await fsp.writeFile(wgBin, process.platform === "win32" ? `@"${process.execPath}" "${wgFake}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${wgFake}" "$@"\n`, {mode: 0o755});
const freeTcp = () => new Promise(r => { const x = net.createServer().listen(0, "127.0.0.1", () => { const p = x.address().port; x.close(() => r(p)); }); });
const freeUdp = () => new Promise(r => { const x = dgram.createSocket("udp4"); x.bind(0, "127.0.0.1", () => { const p = x.address().port; x.close(() => r(p)); }); });
/* a request as it arrives through the tunnel: to the tunnel's own address, by way of the helper */
const viaTunnel = (tport, p, {method = "GET", body, headers = {}} = {}) => new Promise((res, rej) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({host: "127.0.0.1", port: tport, path: p, method, headers: {host: "10.177.17.1", ...(data ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...headers}},
    x => { let t = ""; x.on("data", d => { t += d; }); x.on("end", () => { let json = null; try { json = JSON.parse(t); } catch {} res({status: x.statusCode, json}); }); });
  r.on("error", rej); r.end(data);
});
/* a home router that speaks UPnP, and one that speaks NAT-PMP */
async function fakeRouter(){
  const R = {calls: [], external: "198.51.100.7", only725: false, location: ""};
  const web = http.createServer(async (req, res) => {
    if (req.url === "/desc.xml") return res.end(`<?xml version="1.0"?><root><device><deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType><serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/ctl/L3F</controlURL></service></serviceList>
      <deviceList><device><deviceList><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></serviceList></device></deviceList></device></deviceList></device></root>`);
    let body = ""; for await (const c of req) body += c;
    const action = /#(\w+)"/.exec(req.headers.soapaction || "")?.[1], arg = k => new RegExp(`<${k}>([^<]*)</${k}>`).exec(body)?.[1];
    R.calls.push({url: req.url, action, port: arg("NewExternalPort"), proto: arg("NewProtocol"), client: arg("NewInternalClient"), lease: arg("NewLeaseDuration")});
    if (req.url !== "/ctl/IPConn"){ res.writeHead(404); return res.end(); }
    if (action === "AddPortMapping" && R.only725 && arg("NewLeaseDuration") !== "0"){ res.writeHead(500); return res.end("<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>725</errorCode></UPnPError></detail></s:Fault></s:Body></s:Envelope>"); }
    res.end(action === "GetExternalIPAddress" ? `<s:Envelope><s:Body><u:GetExternalIPAddressResponse><NewExternalIPAddress>${R.external}</NewExternalIPAddress></u:GetExternalIPAddressResponse></s:Body></s:Envelope>` : "<s:Envelope><s:Body/></s:Envelope>");
  });
  await new Promise(r => web.listen(0, "127.0.0.1", r));
  const udp = dgram.createSocket("udp4");
  udp.on("message", (m, from) => { if (/^M-SEARCH/.test(m.toString())) udp.send(`HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\nLOCATION: ${R.location || `http://127.0.0.1:${web.address().port}/desc.xml`}\r\n\r\n`, from.port, from.address); });
  await new Promise(r => udp.bind(0, "127.0.0.1", r));
  R.ssdp = {address: "127.0.0.1", port: udp.address().port}; R.close = () => { udp.close(); web.closeAllConnections(); web.close(); };
  return R;
}
async function fakePmp(){
  const P = {lifetimes: []}, udp = dgram.createSocket("udp4");
  udp.on("message", (m, from) => {
    if (m[1] === 0) return udp.send(Buffer.from([0, 128, 0, 0, 0, 0, 0, 9, 203, 0, 113, 9]), from.port, from.address);
    const out = Buffer.alloc(16); out[1] = 129; out.writeUInt32BE(9, 4); m.copy(out, 8, 4, 6); out.writeUInt16BE(m.readUInt16BE(4), 10); out.writeUInt32BE(m.readUInt32BE(8), 12);
    P.lifetimes.push(m.readUInt32BE(8)); udp.send(out, from.port, from.address);
  });
  await new Promise(r => udp.bind(0, "127.0.0.1", r));
  P.port = udp.address().port; P.close = () => udp.close();
  return P;
}

test("pure: WireGuard keys and profiles", () => {
  const b64 = h => Buffer.from(h, "hex").toString("base64");   // RFC 7748, section 6.1
  assert.equal(wgPublic(b64("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")), b64("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"));
  assert.equal(wgPublic(b64("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")), b64("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f"));
  const a = wgKeys(), b = wgKeys(); assert.ok(isKey(a.privateKey) && isKey(a.publicKey)); assert.notEqual(a.privateKey, b.privateKey); assert.equal(wgPublic(a.privateKey), a.publicKey);
  for (const bad of ["", "abc", "A".repeat(44), null, a.privateKey + "\n[Peer]"]) assert.equal(isKey(bad), false);
  const phone = phoneConf({privateKey: b.privateKey, n: 2, psk: a.publicKey, serverPublic: a.publicKey, endpoint: "192.168.1.20:7718"});
  assert.match(phone, /^\[Interface\]\nPrivateKey = \S+\nAddress = 10\.177\.17\.2\/32\nMTU = 1280\n\n\[Peer\]\nPublicKey = \S+\nPresharedKey = \S+\nAllowedIPs = 10\.177\.17\.1\/32\nEndpoint = 192\.168\.1\.20:7718\nPersistentKeepalive = 25\n$/);
  assert.match(qrSvg(phone), /^<svg /, "a profile fits in a QR code");
  const server = serverConf({privateKey: a.privateKey, port: 7718, peers: [{publicKey: b.publicKey, psk: a.publicKey, n: 2}, {publicKey: a.publicKey, psk: b.publicKey, n: 3}], target: "127.0.0.1:4000"});
  assert.equal(server.match(/^\[Peer\]$/gm).length, 2); assert.match(server, /AllowedIPs = 10\.177\.17\.3\/32/); assert.match(server, /\[TCPServerTunnel\]\nListenPort = 80\nTarget = 127\.0\.0\.1:4000\n$/);
  assert.ok(!/0\.0\.0\.0|::\/0/.test(server + phone), "neither end routes anything but the other's one address");
  assert.deepEqual(["myhome.duckdns.org", "MyHome.example.org:51820", "203.0.113.7", "[2001:db8::1]:9", "has space", "http://x.y", "a:b", "x:70000", ""].map(h => cleanEndpoint(h, 7718)),
    ["myhome.duckdns.org:7718", "myhome.example.org:51820", "203.0.113.7:7718", "[2001:db8::1]:9", "", "", "", "", ""]);
  assert.equal(freeAddress([]), 2); assert.equal(freeAddress([{n: 2}, {n: 4}]), 3);
  for (const [k, v] of Object.entries(TUNNEL.builds)){ assert.match(v.sha256, /^[0-9a-f]{64}$/, k); assert.match(v.file, /^wireproxy_\w+\.tar\.gz$/, k); }
  assert.deepEqual(["8.8.8.8", "198.51.100.7", "192.168.1.1", "10.0.0.1", "172.20.1.1", "100.72.3.4", "100.128.0.1", "127.0.0.1", "", "nope"].map(isPublicIp), [true, true, false, false, false, false, true, false, false, false]);
});
test("away from home: asking the router for one port, by UPnP or NAT-PMP", async () => {
  const r = await fakeRouter(), pmp = await fakePmp(), dead = {address: "127.0.0.1", port: await freeUdp()};
  try {
    const m = await upnp(7718, {ssdp: r.ssdp, timeout: 900});
    assert.deepEqual([m.via, m.address, m.port, m.lifetime], ["upnp", "198.51.100.7", 7718, 3600]);
    const add = r.calls.find(c => c.action === "AddPortMapping");
    assert.deepEqual([add.url, add.port, add.proto, add.client, add.lease], ["/ctl/IPConn", "7718", "UDP", "127.0.0.1", "3600"], "one UDP port, sent to this computer, on the service that forwards ports");
    await m.close(); assert.equal(r.calls.at(-1).action, "DeletePortMapping");
    r.only725 = true; r.calls.length = 0;
    assert.equal((await upnp(7718, {ssdp: r.ssdp, timeout: 900})).lifetime, 0); assert.deepEqual(r.calls.filter(c => c.action === "AddPortMapping").map(c => c.lease), ["3600", "0"], "a router that only makes permanent mappings gets asked again");
    r.location = "http://192.0.2.9:1/desc.xml";
    await assert.rejects(upnp(7718, {ssdp: r.ssdp, timeout: 450}), /no answer/, "an answer that points at some other machine is ignored");
    const n = await natpmp(7718, {gateway: "127.0.0.1", gatewayPort: pmp.port, timeout: 900});
    assert.deepEqual([n.via, n.address, n.port, n.lifetime], ["natpmp", "203.0.113.9", 7718, 3600]);
    await n.close(); assert.deepEqual(pmp.lifetimes, [3600, 0]);
    assert.equal((await openPort(7718, {ssdp: dead, timeout: 300, gateways: ["127.0.0.1"], gatewayPort: pmp.port})).via, "natpmp", "falls back when nothing answers UPnP");
    await assert.rejects(openPort(7718, {ssdp: dead, timeout: 300, gateways: []}), /UPnP in the router's settings/);
  } finally { r.close(); pmp.close(); }
});
test("phone over WireGuard: its own key, its own listener, never admin; removing the phone removes its key", async () => {
  if (!lanAddresses().length) return console.log("     (no network interface here; skipped)");
  const h = path.join(home, "wg"), tport = await freeTcp(), uport = await freeUdp(), router = await fakeRouter(); process.env.FAKE_TUNNEL_PORT = String(tport);
  const open = () => createStation({home: h, port: 0, tunnelBin: wgBin, tunnelPort: uport, portmap: {ssdp: router.ssdp, timeout: 900, gateways: []}});
  let T = await open(), c = client(T);
  const tun = (p, o) => viaTunnel(tport, p, o), seenFile = path.join(h, "tunnel.conf.seen");
  const seen = n => until(() => { try { const j = JSON.parse(fs.readFileSync(seenFile, "utf8")); process.kill(j.pid, 0); return j.peers.length === n ? j : null; } catch { return null; } });
  const away = () => until(async () => { const x = (await c("/igloo/status")).tunnel.away; return x.state !== "trying" ? x : null; });
  try {
    let s = await c("/igloo/status"); assert.deepEqual([s.phone, s.tunnel.on], [false, false]);
    const start = await c("/igloo/pair/start", {body: {via: "wireguard"}}), key = T.state.pair.key;
    assert.equal(start.via, "wireguard"); assert.equal(start.link, `http://10.177.17.1/#pair=${key}`); assert.match(start.qr, /^<svg /);
    s = await c("/igloo/status"); assert.deepEqual([s.phone, s.tunnel.on, s.tunnel.running, s.tunnel.port, s.tunnel.error], [true, true, true, uport, ""]);
    const prof = start.wg.profiles[0], val = k => new RegExp(`^${k} = (.+)$`, "m").exec(prof.conf)[1];
    assert.deepEqual([start.wg.profiles.length, prof.where, prof.endpoint], [1, "home", `${lanAddresses()[0]}:${uport}`]); assert.match(prof.qr, /^<svg /);
    assert.deepEqual([val("Address"), val("AllowedIPs"), val("Endpoint")], ["10.177.17.2/32", "10.177.17.1/32", prof.endpoint], "only this computer is reached through the tunnel; the rest of the phone's traffic is untouched");
    assert.equal(val("PublicKey"), wgPublic(T.cfg.tunnel.privateKey));
    assert.deepEqual((await seen(1)).peers, [{publicKey: wgPublic(val("PrivateKey")), allowed: "10.177.17.2/32"}], "the helper was started with the public half of this phone's key");
    assert.ok(!(fs.readFileSync(path.join(h, "station.json"), "utf8") + fs.readFileSync(path.join(h, "tunnel.conf"), "utf8")).includes(val("PrivateKey")), "the phone's private key is shown once and not kept");
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(h, "tunnel.conf")).mode & 0o077, 0, "this computer's key is readable by the owner only");

    assert.equal((await tun("/igloo/hello")).json.level, "none", "what arrives through the tunnel is never admin, though it comes from this computer with no Origin");
    for (const [p, o] of [["/igloo/pair/start", {method: "POST"}], ["/igloo/devices"], ["/igloo/tunnel", {method: "POST", body: {on: false}}], ["/igloo/setup"]]) assert.equal((await tun(p, o)).status, 403, p);
    assert.equal((await tun("/")).status, 200, "it can load the page");
    assert.equal((await tun("/igloo/hello", {headers: {host: "127.0.0.1"}})).status, 421);
    assert.equal((await tun("/igloo/hello", {headers: {origin: `http://127.0.0.1:${T.port}`}})).json.level, "none", "claiming to be the app's own page doesn't help");
    assert.equal((await tun("/v1/models")).status, 401);

    const o = {origin: "http://10.177.17.1"};
    assert.equal((await c("/igloo/pair", {body: {key}})).error.code, "tunnel_only", "the pairing key is only good through the tunnel");
    const ok = await tun("/igloo/pair", {method: "POST", headers: o, body: {key, name: "Pixel"}}); assert.equal(ok.status, 200);
    const auth = {...o, authorization: "Bearer " + ok.json.token};
    assert.equal((await tun("/igloo/hello", {headers: auth})).json.level, "play"); assert.equal((await tun("/v1/models", {headers: auth})).status, 200);
    assert.equal((await tun("/igloo/pair/start", {method: "POST", headers: auth})).status, 403, "a paired phone still can't add phones");
    assert.deepEqual((await c("/igloo/devices")).devices.map(d => [d.name, d.via]), [["Pixel", "wireguard"]]); assert.equal((await c("/igloo/status")).tunnel.phones, 1);

    const two = await c("/igloo/pair/start", {body: {via: "wireguard"}});
    assert.match(two.wg.profiles[0].conf, /^Address = 10\.177\.17\.3\/32$/m); const pid2 = (await seen(2)).pid;

    await c("/igloo/tunnel", {body: {away: true}});
    let aw = await away(); assert.deepEqual([aw.on, aw.state, aw.address, aw.via], [true, "open", `198.51.100.7:${uport}`, "upnp"]);
    assert.equal(router.calls.find(x => x.action === "AddPortMapping").port, String(uport), "the only port opened is the tunnel's");
    assert.deepEqual((await c("/igloo/pair/start")).pair.wg.profiles.map(x => [x.where, x.endpoint]), [["home", prof.endpoint], ["away", `198.51.100.7:${uport}`]]);
    assert.equal((await seen(2)).pid, pid2, "changing a setting doesn't drop the phones that are connected");
    router.external = "100.72.3.4"; await c("/igloo/tunnel", {body: {away: false}}); await c("/igloo/tunnel", {body: {away: true}});
    aw = await away(); assert.equal(aw.state, "failed"); assert.match(aw.error, /shares one public address/);
    assert.match((await c("/igloo/tunnel", {body: {host: "not an address!"}})).error.message, /doesn't look like an address/);
    aw = (await c("/igloo/tunnel", {body: {host: "myhome.example.org"}})).tunnel.away; assert.deepEqual([aw.state, aw.address, aw.via], ["open", `myhome.example.org:${uport}`, "manual"]);
    await until(() => router.calls.at(-1).action === "DeletePortMapping");   // the router's mapping is given back

    await c("/igloo/devices/" + (await c("/igloo/devices")).devices[0].id, {method: "DELETE"});
    const left = await seen(1); assert.equal(left.peers[0].allowed, "10.177.17.3/32", "the removed phone's key is gone from the tunnel");
    assert.equal((await tun("/igloo/hello", {headers: auth})).json.level, "none");

    const pub = T.cfg.tunnel.publicKey; await T.close();
    assert.throws(() => process.kill(left.pid, 0), "the helper stops with the app");
    T = await open(); c = client(T);
    assert.deepEqual([T.cfg.tunnel.publicKey, T.cfg.tunnel.port], [pub, uport], "this computer keeps its key and port, so paired phones keep working");
    assert.notEqual((await seen(1)).pid, left.pid); assert.equal((await c("/igloo/status")).tunnel.away.via, "manual");
    T.cfg.tunnel.peers[0].at = 0; await T.setTunnel(false); await T.setTunnel(true);
    s = await c("/igloo/status"); assert.deepEqual([T.cfg.tunnel.peers.length, s.tunnel.on, s.tunnel.running], [0, true, false], "a profile nobody finished pairing is forgotten, and with no phones nothing listens");
    assert.equal((await c("/igloo/tunnel", {body: {on: false}})).phone, false);
  } finally { await T.close(); router.close(); }
});

let failed = 0;
for (const [name, fn] of tests){
  try { await fn(); passed++; console.log("ok  ", name); }
  catch (e) { failed++; console.log("FAIL", name, "\n    ", String(e?.stack || e).split("\n").slice(0, 6).join("\n     ")); }
}
await station.close(); hfServer.closeAllConnections(); hfServer.close(); relServer.closeAllConnections(); relServer.close(); await fsp.rm(home, {recursive: true, force: true});
console.log(failed ? `\n${failed} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failed ? 1 : 0);
