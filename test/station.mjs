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
import {CATALOG, TIER_ORDER, tierForName} from "../desktop/catalog.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
let passed = 0; const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;){ const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting"); await sleep(40); } };

/* a fake Hugging Face: one repo with a Q4 and a Q8 file, range requests, and counters to see what was asked for */
const WEIGHTS = crypto.randomBytes(300000), SHA = crypto.createHash("sha256").update(WEIGHTS).digest("hex");
const hfLog = [];
let cutAfter = 0;   // when set, the next download is cut off after this many bytes
const hfServer = http.createServer((req, res) => {
  hfLog.push(`${req.method} ${req.url}${req.headers.range ? " " + req.headers.range : ""}`);
  if (req.url.startsWith("/api/models/test/Tiny-GGUF/tree/main")) return res.end(JSON.stringify([
    {type: "file", path: "README.md", size: 10}, {type: "file", path: "tiny-Q8_0.gguf", size: 999, lfs: {oid: "0", size: 999}},
    {type: "file", path: "tiny-Q4_K_M.gguf", size: 130, lfs: {oid: SHA, size: WEIGHTS.length}}, {type: "file", path: "mmproj-tiny-Q4_K_M.gguf", size: 5}]));
  if (req.url.startsWith("/api/models/test/Bad-GGUF/tree/main")) return res.end(JSON.stringify([{type: "file", path: "bad-Q4_K_M.gguf", size: 1, lfs: {oid: "f".repeat(64), size: WEIGHTS.length}}]));
  if (/^\/test\/(Tiny|Bad)-GGUF\/resolve\/main\/(tiny|bad)-Q4_K_M\.gguf$/.test(req.url)){
    const from = +(/bytes=(\d+)-/.exec(req.headers.range || "")?.[1] || 0), data = WEIGHTS.subarray(from);
    res.writeHead(from ? 206 : 200, {"content-length": data.length});
    if (cutAfter){ const n = cutAfter; cutAfter = 0; res.write(data.subarray(0, n)); return setTimeout(() => res.destroy(), 30); }
    return res.end(data);
  }
  res.writeHead(404); res.end("{}");
});
await new Promise(r => hfServer.listen(0, "127.0.0.1", r));
const hf = `http://127.0.0.1:${hfServer.address().port}`;

const home = await fsp.mkdtemp(path.join(os.tmpdir(), "cz-station-"));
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
const call = async (p, {method = "GET", body, headers = {}, raw} = {}) => {
  const r = await fetch(base + p, {method, headers: {...(body ? {"content-type": "application/json"} : {}), ...headers}, body: body ? JSON.stringify(body) : undefined});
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
  const hello = await call("/cz/hello"); assert.equal(hello.json.level, "admin"); assert.equal(hello.json.app, "cartridge-zone-station");
  assert.equal((await call("/cz/hello", {headers: {origin: base}})).json.level, "admin", "the page itself, same origin");
  assert.equal((await call("/cz/hello", {headers: {"sec-fetch-site": "cross-site"}})).json.level, "none", "a cross-site request without an Origin header");
  const evil = await call("/cz/status", {headers: {origin: "https://evil.example"}}); assert.equal(evil.status, 403); assert.equal(evil.headers.get("access-control-allow-origin"), null);
  assert.equal((await call("/cz/pair/start", {method: "POST", headers: {origin: "https://evil.example"}})).status, 403);
  assert.equal((await call("/cz/hello", {headers: {origin: "null"}})).status, 403, "sandboxed frames and file pages have origin null");
  const rebind = await new Promise(res => http.get({host: "127.0.0.1", port: station.port, path: "/cz/hello", headers: {host: "evil.example"}}, r => { r.resume(); res(r.statusCode); }));
  assert.equal(rebind, 421, "DNS rebinding: wrong host name");
  const pre = await fetch(base + "/v1/chat/completions", {method: "OPTIONS", headers: {origin: "https://evil.example", "access-control-request-method": "POST"}}); assert.equal(pre.status, 403);
});
test("the hosted site may talk, but only after pairing", async () => {
  const o = {origin: "https://cpaik.github.io"};
  const hello = await call("/cz/hello", {headers: o}); assert.equal(hello.json.level, "none"); assert.equal(hello.headers.get("access-control-allow-origin"), o.origin);
  const pre = await fetch(base + "/v1/chat/completions", {method: "OPTIONS", headers: {...o, "access-control-request-method": "POST", "access-control-request-private-network": "true"}});
  assert.equal(pre.status, 204); assert.equal(pre.headers.get("access-control-allow-private-network"), "true");
  assert.equal((await call("/v1/models", {headers: o})).status, 401);
  assert.equal((await call("/cz/pair", {method: "POST", headers: o, body: {code: "123456"}})).status, 410, "no code is waiting");
  const start = await call("/cz/pair/start", {method: "POST"}); assert.match(start.json.code, /^\d{6}$/);
  const wrong = start.json.code === "000000" ? "111111" : "000000";
  assert.equal((await call("/cz/pair", {method: "POST", headers: o, body: {code: wrong}})).status, 401);
  const ok = await call("/cz/pair", {method: "POST", headers: o, body: {code: start.json.code, name: "Kitchen <b>tablet</b>"}});
  assert.equal(ok.status, 200); assert.ok(ok.json.token.length > 30); assert.equal(ok.json.device.name, "Kitchen btablet/b");
  assert.equal((await call("/cz/pair", {method: "POST", headers: o, body: {code: start.json.code}})).status, 410, "a code pairs one device");
  const auth = {...o, authorization: "Bearer " + ok.json.token};
  assert.equal((await call("/cz/hello", {headers: auth})).json.level, "play");
  assert.equal((await call("/v1/models", {headers: auth})).status, 200);
  assert.equal((await call("/cz/pair/start", {method: "POST", headers: auth})).status, 403, "a paired device can't mint codes");
  assert.equal((await call("/cz/models/install", {method: "POST", headers: auth, body: {key: "tiny"}})).status, 403, "or install models");
  assert.ok(!JSON.stringify(station.cfg.devices).includes(ok.json.token), "only a hash of the token is kept");
  const devs = await call("/cz/devices"); assert.equal(devs.json.devices.length, 1);
  await call("/cz/devices/" + devs.json.devices[0].id, {method: "DELETE"});
  assert.equal((await call("/v1/models", {headers: auth})).status, 401, "revoked");
});
test("five wrong codes burn the code", async () => {
  const start = await call("/cz/pair/start", {method: "POST"}), wrong = start.json.code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await call("/cz/pair", {method: "POST", body: {code: wrong}})).status, 401);
  assert.equal((await call("/cz/pair", {method: "POST", body: {code: start.json.code}})).status, 410);
});
test("a developer's page on localhost can play without pairing", async () => {
  const o = {origin: "http://localhost:5173"};
  assert.equal((await call("/cz/hello", {headers: o})).json.level, "play");
  assert.equal((await call("/cz/pair/start", {method: "POST", headers: o})).status, 403);
});

test("install: downloads the Q4 file, verifies it, and resumes a cut-off download", async () => {
  assert.equal((await call("/v1/chat/completions", {method: "POST", body: {messages: [{role: "user", content: "hi"}]}})).json.error.code, "no_model");
  cutAfter = 120000;
  await call("/cz/models/install", {method: "POST", body: {key: "tiny"}});
  const failed = await until(async () => { const d = (await call("/cz/status")).json.downloads.tiny; return d?.error ? d : null; });
  assert.match(failed.error, /incomplete|terminated|aborted|closed|socket/i);
  const part = path.join(home, "models", "tiny", "tiny-Q4_K_M.gguf.part"); const got = fs.statSync(part).size; assert.ok(got > 0 && got < WEIGHTS.length, "the partial file is kept");
  await call("/cz/models/install", {method: "POST", body: {key: "tiny"}});
  await until(async () => (await call("/cz/models")).json.models.find(m => m.key === "tiny").installed);
  assert.ok(hfLog.some(l => l.includes(`bytes=${got}-`)), "the second try asked only for the missing bytes");
  assert.ok(fs.readFileSync(path.join(home, "models", "tiny", "tiny-Q4_K_M.gguf")).equals(WEIGHTS));
  assert.ok(!hfLog.some(l => l.includes("Q8_0.gguf") && l.startsWith("GET /test")), "the larger quantization was never fetched");
});
test("install: a file that fails its checksum is thrown away", async () => {
  await call("/cz/models/install", {method: "POST", body: {key: "bad"}});
  const d = await until(async () => { const x = (await call("/cz/status")).json.downloads.bad; return x?.error ? x : null; });
  assert.match(d.error, /checksum/); assert.ok(!fs.existsSync(path.join(home, "models", "bad", "bad-Q4_K_M.gguf")));
  assert.equal((await call("/cz/models")).json.models.find(m => m.key === "bad").installed, false);
  assert.equal((await call("/cz/models/install", {method: "POST", body: {key: "nope"}})).status, 404);
});

test("run: starts llama-server, waits for it, and proxies chat", async () => {
  assert.equal((await call("/cz/run", {method: "POST", body: {key: "bad"}})).status, 404, "not installed");
  const run = await call("/cz/run", {method: "POST", body: {key: "tiny"}}); assert.equal(run.status, 200); assert.equal(run.json.running.key, "tiny");
  const models = await call("/v1/models"); assert.deepEqual(models.json.data.map(m => [m.id, m.ready]), [["tiny", true]]);
  const r = await call("/v1/chat/completions", {method: "POST", body: {model: "whatever", messages: [{role: "user", content: "hi"}], extra_body: {enable_thinking: false}}});
  assert.equal(r.json.choices[0].message.content, "Spoken by the fake llama server.");
  assert.deepEqual(r.json.echo, {model: "tiny", kwargs: {enable_thinking: false}, format: null, extra_body: false});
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
test("chat: one generation at a time, in order", async () => {
  const t0 = Date.now(), order = [];
  await Promise.all([1, 2, 3].map(async i => { await sleep(i * 15); await sse(await call("/v1/chat/completions", {raw: true, method: "POST", body: {stream: true, messages: [{role: "user", content: "n" + i}]}})); order.push(i); }));
  assert.deepEqual(order, [1, 2, 3]); assert.ok(Date.now() - t0 >= 60, "three streams of five words did not overlap");
  assert.equal((await call("/cz/status")).json.waiting, 0);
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
});
test("run: a model that dies while loading reports why, and the station stays up", async () => {
  const dir = path.join(home, "models", "broken"); await fsp.mkdir(dir, {recursive: true});
  await fsp.writeFile(path.join(dir, "broken.gguf"), "x"); await fsp.writeFile(path.join(dir, "model.json"), JSON.stringify({files: ["broken.gguf"], size: 1}));
  station.cfg.custom.push({key: "broken", tier: "pocket", name: "Broken", by: "test", repo: "test/Broken-GGUF", custom: true});
  const r = await call("/cz/run", {method: "POST", body: {key: "broken"}});
  assert.equal(r.status, 500); assert.match(r.json.error.message, /stopped while loading.*failed to load model/);
  const s = (await call("/cz/status")).json; assert.equal(s.running, null); assert.equal(s.starting, null);
  assert.equal((await call("/cz/run", {method: "POST", body: {key: "tiny"}})).status, 200, "the good model still starts afterwards");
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
  assert.deepEqual((await call("/cz/server", {method: "POST", body: {url: u, key: "sk-local"}})).json.models, ["muse-glimmer:30b", "llama3.2:1b"]);
  const list = (await call("/cz/models")).json.models; assert.equal(list.find(m => m.key === "ext:muse-glimmer:30b").tier, "studio");
  await call("/cz/run", {method: "POST", body: {key: "ext:muse-glimmer:30b"}});
  const r = await call("/v1/chat/completions", {method: "POST", body: {messages: [{role: "user", content: "hi"}], extra_body: {enable_thinking: false}}});
  assert.equal(r.json.choices[0].message.content, "From the other server."); assert.ok(r.json.usage.extra.decode_tokens_per_s > 0);
  assert.equal(seen[0].auth, "Bearer sk-local"); assert.equal(seen[0].body.model, "muse-glimmer:30b"); assert.ok(!("extra_body" in seen[0].body) && !("chat_template_kwargs" in seen[0].body));
  assert.equal((await call("/cz/status")).json.running.kind, "server");
  assert.equal((await call("/cz/server", {method: "POST", body: {url: "not a url"}})).status, 400);
  await call("/cz/server", {method: "POST", body: {url: ""}}); ollama.close();
  assert.equal((await call("/cz/status")).json.running, null, "dropping the server stops using its model");
});
test("library: carts and games are kept on disk", async () => {
  assert.equal((await call("/cz/library", {method: "POST", body: {id: "../evil", kind: "cart", cart: {}}})).status, 400);
  await call("/cz/library", {method: "POST", body: {id: "my-cart", kind: "cart", title: "My cart", cart: {v: 3, title: "My cart"}}});
  await call("/cz/library", {method: "POST", body: {id: "my-game", kind: "game", title: "My game", html: "<h1>hi</h1>"}});
  const list = (await call("/cz/library")).json.items; assert.deepEqual(list.map(i => i.id).sort(), ["my-cart", "my-game"]); assert.ok(!("html" in list[0]));
  assert.equal((await call("/cz/library/my-game")).json.html, "<h1>hi</h1>");
  assert.equal((await call("/cz/library", {method: "POST", headers: {origin: "http://localhost:5173"}, body: {id: "x", kind: "cart", cart: {}}})).status, 403, "only the app itself writes");
  await call("/cz/library/my-game", {method: "DELETE"}); assert.equal((await call("/cz/library/my-game")).status, 404);
});
test("the page and game files are served; game files can't act as the app", async () => {
  const page = await fetch(base + "/"); assert.equal(page.status, 200); assert.match(await page.text(), /Cartridge Zone/i);
  const game = await fetch(base + "/games/zoltar.html"); assert.equal(game.status, 200); assert.match(game.headers.get("content-security-policy"), /^sandbox/);
  assert.equal((await fetch(base + "/games/%2e%2e/desktop/station.mjs")).status, 404);
  assert.equal((await fetch(base + "/desktop/station.mjs")).status, 404);
  assert.equal((await fetch(base + "/sdk/cartridge.js")).status, 200);
});
test("phone play: other devices reach it only while it's switched on, and must pair", async () => {
  const ip = lanAddresses()[0]; if (!ip) return console.log("     (no network interface here; skipped)");
  const lan = `http://${ip}:${station.port}`;
  await call("/cz/run", {method: "POST", body: {key: "tiny"}});
  await assert.rejects(fetch(lan + "/cz/hello"), "closed until switched on");
  const on = await call("/cz/lan", {method: "POST", body: {on: true}}); assert.deepEqual(on.json.lan, {on: true, urls: [lan]});
  const hello = await (await fetch(lan + "/cz/hello")).json(); assert.equal(hello.level, "none", "another device is nobody until paired");
  assert.equal((await fetch(lan + "/")).status, 200, "it can load the page");
  assert.equal((await fetch(lan + "/cz/pair/start", {method: "POST"})).status, 403);
  const start = await call("/cz/pair/start", {method: "POST"}); assert.deepEqual(start.json.urls, [lan]);
  const paired = await (await fetch(lan + "/cz/pair", {method: "POST", headers: {"content-type": "application/json", origin: lan}, body: JSON.stringify({code: start.json.code, name: "Phone"})})).json();
  const r = await fetch(lan + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", origin: lan, authorization: "Bearer " + paired.token}, body: JSON.stringify({messages: [{role: "user", content: "hi"}]})});
  assert.equal((await r.json()).choices[0].message.content, "Spoken by the fake llama server.");
  await call("/cz/lan", {method: "POST", body: {on: false}});
  await assert.rejects(fetch(lan + "/cz/hello"));
});
test("removing a model stops it and deletes its files; settings survive a restart", async () => {
  const r = await call("/cz/models/tiny", {method: "DELETE"}); assert.equal(r.json.running, null);
  assert.ok(!fs.existsSync(path.join(home, "models", "tiny")));
  const saved = JSON.parse(fs.readFileSync(path.join(home, "station.json"), "utf8"));
  assert.equal(saved.devices.length, 1); assert.equal(saved.devices[0].name, "Phone"); assert.equal(saved.last, "tiny");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(home, "station.json")).mode & 0o077, 0, "settings are readable by the owner only");
});

let failed = 0;
for (const [name, fn] of tests){
  try { await fn(); passed++; console.log("ok  ", name); }
  catch (e) { failed++; console.log("FAIL", name, "\n    ", String(e?.stack || e).split("\n").slice(0, 6).join("\n     ")); }
}
await station.close(); hfServer.closeAllConnections(); hfServer.close(); await fsp.rm(home, {recursive: true, force: true});
console.log(failed ? `\n${failed} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failed ? 1 : 0);
