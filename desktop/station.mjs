#!/usr/bin/env node
/* Igloo Station: the local half of the desktop app. No dependencies; Node 20 or newer.

   It does five things on the player's own computer:
     1. downloads and manages models (GGUF files from Hugging Face, resumable, checksummed);
     2. runs one of them with llama.cpp's llama-server, or forwards to a server the player already runs (Ollama, LM Studio);
     3. answers the OpenAI chat API on http://127.0.0.1:7717/v1, which is the whole interface a game needs;
     4. serves the Igloo page, so the desktop window, a browser tab and a paired phone all play through this model;
     5. keeps a library of carts and games on disk.

   Who may do what:
     admin  the page this station serves, opened on this computer. Installs, removes, pairs, changes settings.
     play   a paired device (bearer token), or a page served from localhost on this computer (a developer's game).
            Chat, model list, start an installed model, read the library.
     none   everyone else. May say hello and offer a pairing code.
   A phone reaches it through a WireGuard tunnel (see tunnel.mjs): what arrives that way comes in on a listener of its
   own and is never admin, whatever it claims.
   It talks to these places and no others: Hugging Face, to download a model the player agreed to; GitHub, for the
   model engine and the WireGuard helper when the app wasn't installed with them, and for a newer list of models; and,
   if "away from home" is on, the home router, to ask for one port. Nothing a player types leaves. */
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import dgram from "node:dgram";
import crypto from "node:crypto";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {CATALOG, CATALOG_VERSION, CATALOG_URL, TIERS, TIER_ORDER, tierForName, cleanCatalog} from "./catalog.mjs";
import {ENGINE, findEngine, fetchEngine} from "./engine.mjs";
import {detectHardware, describeHardware, recommend} from "./hardware.mjs";
import {qrSvg} from "./qr.mjs";
import {TUNNEL, HOST as TUN_HOST, TUNNEL_URL, findTunnel, fetchTunnel, wgKeys, wgPreshared, isKey, freeAddress, serverConf, phoneConf, cleanEndpoint} from "./tunnel.mjs";
import {openPort, isPublicIp} from "./portmap.mjs";

export const VERSION = "0.3.0";
export {CATALOG_URL};
export const DEFAULT_PORT = 7717;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"};
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export class HttpError extends Error {
  constructor(status, message, code){ super(message); this.status = status; this.code = code; }
}

/* This computer's addresses on the local network. Virtual adapters (VPNs, containers, VMs) go last: a phone can't reach those. */
const VIRTUAL = /^(docker|br-|veth|vmnet|vbox|virbr|utun|tun|tap|wg|tailscale|zt|llw|awdl|bridge)|virtual|vethernet|wsl|hyper-v|loopback/i;
export const lanAddresses = () => Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list || []).filter(i => i.family === "IPv4" && !i.internal && !i.address.startsWith("169.254.")).map(i => ({a: i.address, v: VIRTUAL.test(name) ? 1 : 0})))
  .sort((x, y) => x.v - y.v).map(x => x.a);

/* Turn what a game sent into what the model server expects. Games written for the in-browser runtime send WebLLM's
   dialect (a JSON schema as a string, extra_body.enable_thinking); everything else speaks plain OpenAI. */
const PASS = ["messages", "max_tokens", "max_completion_tokens", "temperature", "top_p", "top_k", "min_p", "presence_penalty", "frequency_penalty", "repeat_penalty", "seed", "stop", "stream", "response_format", "tools", "tool_choice", "reasoning_effort"];
/* How hard a reasoning model should think about one request. A game turns it down for a quick line in character and
   leaves it alone for a judgement. Only these words are passed on, and only to a model of ours that reasons. */
const EFFORTS = ["none", "minimal", "low", "medium", "high"];
const MAX_TOKENS = 4096;
/* Some reasoning models have no off switch: they think first whatever they are told, and the thinking is spent out of
   the same token limit as the answer. Ask one for a 60-token line and it comes back empty. So once a model has been
   seen thinking, every request gets this much room on top of what the game asked for, and the thinking itself never
   reaches the game. The second figure is for the one retry when even that wasn't enough. */
const THINK_ROOM = [1024, 3072];
/* Some models think before every answer and have no switch for it: "off" does nothing and the lowest level still costs
   a few hundred tokens, several seconds a line. When a request asks for no thinking (reasoning_effort "none") and the
   model has been seen thinking regardless, the request is ended with a finished one-line thought. The engine continues
   from there, so the model goes straight to its answer. Measured on Muse Glimmer 30B: a line in about a second, not 4 to 13. */
const NO_THOUGHT = "This needs no working out. I know what to say, so I will answer now.";
export function normalize(body, run, room = 0){
  if (!body || typeof body !== "object" || !Array.isArray(body.messages) || !body.messages.length) throw new HttpError(400, "messages must be a non-empty array.");
  // Only the fields a game needs are passed on, with ceilings. Anything else a caller adds (file paths, other models,
  // engine switches, many parallel answers) stops here.
  const b = {}, extra = body.extra_body && typeof body.extra_body === "object" ? body.extra_body : {};
  for (const k of PASS) if (body[k] !== undefined) b[k] = body[k];
  for (const k of ["max_tokens", "max_completion_tokens"]) if (b[k] !== undefined) b[k] = Math.max(1, Math.min(MAX_TOKENS, Math.floor(+b[k]) || 1));
  if (run.kind === "llama" && b.max_tokens === undefined && b.max_completion_tokens === undefined) b.max_tokens = MAX_TOKENS;
  if (room) for (const k of ["max_tokens", "max_completion_tokens"]) if (b[k] !== undefined) b[k] += room;
  if (b.reasoning_effort !== undefined && !(run.kind === "llama" && run.think && EFFORTS.includes(b.reasoning_effort))) delete b.reasoning_effort;
  b.model = run.model;
  const rf = b.response_format;
  if (rf?.type === "json_object" && rf.schema){
    let schema = rf.schema;
    if (typeof schema === "string"){ try { schema = JSON.parse(schema); } catch { schema = null; } }
    b.response_format = schema ? {type: "json_schema", json_schema: {name: "reply", strict: true, schema}} : {type: "json_object"};
  }
  if (b.stream) b.stream_options = {include_usage: true};
  if (run.kind === "llama"){
    // Reasoning models think before every line unless told not to, and a game line doesn't need it.
    const think = extra.enable_thinking ?? (run.think ? false : undefined);
    if (think !== undefined) b.chat_template_kwargs = {enable_thinking: !!think};
  }
  return Object.assign(b, run.request || {});
}

/* Which files of a Hugging Face repo make up the quantization we want. */
export function chooseFiles(tree, pick = "Q4_K_M"){
  const files = (Array.isArray(tree) ? tree : []).filter(f => f.type === "file" && /\.gguf$/i.test(f.path) && !/mmproj/i.test(f.path));
  if (!files.length) return [];
  let hit = files.filter(f => new RegExp(pick, "i").test(f.path));
  if (!hit.length) hit = files.filter(f => /Q4/i.test(f.path));
  if (!hit.length) hit = files;
  const part = /-(\d{5})-of-(\d{5})\.gguf$/i;
  const singles = hit.filter(f => !part.test(f.path)).sort((a, b) => (a.lfs?.size ?? a.size) - (b.lfs?.size ?? b.size));
  let set;
  if (singles.length) set = [singles.find(f => new RegExp(`[-.]${pick}\\.gguf$`, "i").test(f.path)) || singles[0]];
  else {
    const first = hit.filter(f => /-00001-of-/i.test(f.path)).sort((a, b) => a.path.localeCompare(b.path))[0];
    if (!first) return [];
    const stem = first.path.replace(part, "");
    set = hit.filter(f => f.path.replace(part, "") === stem).sort((a, b) => a.path.localeCompare(b.path));
  }
  return set.map(f => ({path: f.path, size: f.lfs?.size ?? f.size ?? 0, sha: f.lfs?.oid || ""}));
}

const MOCK_LINES = ["That's a bold thing to say to someone you just met.", "Go on. I'm listening, against my better judgement.", "Hm. You might be more interesting than you look.", "I've heard worse. Not often, but I have."];
function mockText(b, n){
  const schema = b.response_format?.json_schema?.schema;
  if (schema?.properties){
    const o = {};
    for (const [k, v] of Object.entries(schema.properties)) o[k] = v.enum ? v.enum[0] : v.type === "integer" || v.type === "number" ? 7 : v.type === "boolean" ? true : v.type === "array" ? [] : "A scripted answer.";
    return JSON.stringify(o);
  }
  return b.response_format ? "{}" : MOCK_LINES[n % MOCK_LINES.length];
}

export async function createStation(opts = {}){
  const home = opts.home || process.env.IGLOO_HOME || path.join(os.homedir(), ".igloo");
  const root = opts.root || path.resolve(HERE, "..");
  const hf = String(opts.hf || process.env.IGLOO_HF || "https://huggingface.co").replace(/\/+$/, "");
  const webOrigins = new Set(opts.origins || ["https://cpaik.github.io"]);
  const modelsDir = path.join(home, "models"), libDir = path.join(home, "library"), cfgFile = path.join(home, "station.json");
  await fsp.mkdir(modelsDir, {recursive: true}); await fsp.mkdir(libDir, {recursive: true});

  const cfg = {name: os.hostname().replace(/\.local$/, "") || "This computer", devices: [], lan: false, server: null, custom: [], tiers: {}, last: "", setup: {done: false}, idleMin: 20, updates: true, speeds: {}, thinks: {},
    tunnel: {on: false, port: 0, privateKey: "", publicKey: "", host: "", away: false, peers: []}};
  try { const saved = JSON.parse(await fsp.readFile(cfgFile, "utf8")); Object.assign(cfg, saved, {tunnel: {...cfg.tunnel, ...saved.tunnel}, speeds: {...saved.speeds}, thinks: {...saved.thinks}}); } catch {}
  if (!Array.isArray(cfg.tunnel.peers)) cfg.tunnel.peers = [];
  let writing = Promise.resolve();
  const saveCfg = () => (writing = writing.then(async () => { const tmp = cfgFile + ".tmp"; await fsp.writeFile(tmp, JSON.stringify(cfg, null, 2), {mode: 0o600}); await fsp.rename(tmp, cfgFile); }).catch(e => console.error("station: couldn't save settings", e)));

  const st = {running: null, starting: null, startP: null, downloads: {}, aborts: {}, jobs: {}, pair: null, queue: Promise.resolve(), waiting: 0, error: "", external: [], externalAt: 0, mockN: 0,
    lastUse: Date.now(), engine: null, engineP: null, hw: null, remote: null,
    tunnel: {running: false, error: "", fetch: null}, tunnelP: null, away: {state: "off", address: "", via: "", error: ""}, setup: {phase: "", pick: "", starter: "", error: ""},
    mockHave: new Set(opts.mockFresh ? [] : CATALOG.map(m => m.key))};
  const timers = [];
  let port = 0;
  const servers = [];

  /* ---------- models on disk ---------- */
  const catalog = () => [...(st.remote || CATALOG), ...cfg.custom];
  /* A newer list of models, if the project has published one. It can only name models (see cleanCatalog). */
  const remoteFile = path.join(home, "catalog.json");
  const useRemote = j => { const c = cleanCatalog(j); if (c && c.version > CATALOG_VERSION){ st.remote = c.models; return true; } return false; };
  try { useRemote(JSON.parse(await fsp.readFile(remoteFile, "utf8"))); } catch {}
  async function refreshCatalog(){
    if (!opts.catalogUrl) return false;
    try {
      const r = await fetch(opts.catalogUrl, {signal: AbortSignal.timeout(15000)}); if (!r.ok) return false;
      const j = await r.json(); if (!useRemote(j)) return false;
      await fsp.writeFile(remoteFile, JSON.stringify(j)); return true;
    } catch { return false; }
  }
  const modelDir = key => path.join(modelsDir, key.replace(/[^a-z0-9_.-]/gi, "_"));
  async function installed(key){
    if (opts.mock) return st.mockHave.has(key) ? {files: ["mock.gguf"], size: 0} : null;
    try {
      const m = JSON.parse(await fsp.readFile(path.join(modelDir(key), "model.json"), "utf8"));
      await fsp.access(path.isAbsolute(m.files[0]) ? m.files[0] : path.join(modelDir(key), m.files[0]));
      return m;
    } catch { return null; }
  }
  async function refreshExternal(force){
    if (!cfg.server?.url){ st.external = []; return; }
    if (!force && Date.now() - st.externalAt < 5000) return;
    st.externalAt = Date.now();
    try {
      const r = await fetch(cfg.server.url.replace(/\/+$/, "") + "/models", {headers: cfg.server.key ? {authorization: "Bearer " + cfg.server.key} : {}, signal: AbortSignal.timeout(3000)});
      const j = r.ok ? await r.json() : {};
      st.external = (j.data || j.models || []).map(m => clean(m.id || m.name, 120)).filter(Boolean).slice(0, 100);
    } catch { st.external = []; }
  }
  async function listModels(){
    await refreshExternal();
    const out = [];
    for (const m of catalog()){
      const inst = await installed(m.key);
      out.push({key: m.key, tier: m.tier, name: m.name, by: m.by, note: m.note || "", repo: m.repo || "", custom: !!m.custom, source: "download", ctx: m.ctx || 8192, gb: inst?.size ? +(inst.size / 1e9).toFixed(1) : m.gb || 0,
        installed: !!inst, running: st.running?.key === m.key, starting: st.starting?.key === m.key, download: st.downloads[m.key] || null, tps: cfg.speeds[m.key] || 0});
    }
    for (const id of st.external){
      const key = "ext:" + id;
      out.push({key, tier: cfg.tiers[key] || tierForName(id), name: id, by: "your own server", note: "", repo: "", custom: false, source: "server", gb: 0, installed: true, running: st.running?.key === key, starting: st.starting?.key === key, download: null, tps: cfg.speeds[key] || 0});
    }
    return out;
  }

  async function resolveFiles(m){
    let r;
    try { r = await fetch(`${hf}/api/models/${m.repo}/tree/main?recursive=true`, {signal: AbortSignal.timeout(20000)}); }
    catch (e) { throw new HttpError(502, `Couldn't reach Hugging Face to look up ${m.name}. Check your connection.`); }
    if (r.status === 401 || r.status === 404) throw new HttpError(502, `Hugging Face has no public model named ${m.repo}.`);
    if (!r.ok) throw new HttpError(502, `Hugging Face answered ${r.status} for ${m.repo}.`);
    const files = chooseFiles(await r.json(), m.pick);
    if (!files.length) throw new HttpError(502, `${m.repo} has no GGUF file to download.`);
    return files;
  }
  async function fetchFile(m, f, dir, dl, signal){
    const name = path.basename(f.path), dest = path.join(dir, name), part = dest + ".part";
    try { if ((await fsp.stat(dest)).size === f.size){ dl.done += f.size; return name; } } catch {}
    let have = 0; try { have = (await fsp.stat(part)).size; } catch {}
    if (have > f.size){ await fsp.rm(part, {force: true}); have = 0; }
    let hash = crypto.createHash("sha256");
    if (have) for await (const c of fs.createReadStream(part)) hash.update(c);
    dl.done += have;
    if (have < f.size || !f.size){
      const url = `${hf}/${m.repo}/resolve/main/${f.path.split("/").map(encodeURIComponent).join("/")}`;
      const r = await fetch(url, {headers: have ? {range: `bytes=${have}-`} : {}, signal});
      if (have && r.status !== 206){ dl.done -= have; have = 0; hash = crypto.createHash("sha256"); }   // the server ignored the range: start over
      if (!r.ok) throw new Error(`Hugging Face answered ${r.status} for ${name}.`);
      const out = fs.createWriteStream(part, {flags: have ? "a" : "w"});
      try {
        for await (const c of r.body){ hash.update(c); dl.done += c.length; pace(dl); if (!out.write(c)) await once(out, "drain"); }
      } finally { await new Promise(res => out.end(res)); }
    }
    const size = (await fsp.stat(part)).size;
    if (f.size && size !== f.size) throw new Error(`${name} arrived incomplete (${size} of ${f.size} bytes). Press Install again to resume.`);
    if (f.sha && hash.digest("hex") !== f.sha){ await fsp.rm(part, {force: true}); throw new Error(`${name} failed its checksum and was deleted. Press Install to download it again.`); }
    await fsp.rename(part, dest);
    return name;
  }
  /* Bytes per second, averaged over the last few seconds, for "4 minutes left". */
  function pace(dl){
    const now = Date.now();
    if (!dl.t){ dl.t = now; dl.mark = dl.done; return; }
    if (now - dl.t < 1000) return;
    const r = (dl.done - dl.mark) / ((now - dl.t) / 1000);
    dl.rate = Math.round(dl.rate ? dl.rate * 0.6 + r * 0.4 : r); dl.t = now; dl.mark = dl.done;
  }
  /* Start (or resume) a download. Returns a promise that settles when it ends: true if the model is now installed. */
  function install(key){
    const m = catalog().find(x => x.key === key);
    if (!m || !m.repo) throw new HttpError(404, "Unknown model.");
    if (st.downloads[key] && !st.downloads[key].error) return st.jobs[key];
    const dl = st.downloads[key] = {done: 0, total: 0, file: "", error: "", rate: 0}, ac = st.aborts[key] = new AbortController();
    return st.jobs[key] = (async () => {
      if (opts.mock){   // a pretend download, so the demo shows what a real one looks like
        dl.total = Math.round((m.gb || 1) * 1e9); dl.file = "demo.gguf";
        for (let i = 1; i <= 20; i++){ await sleep(opts.mockInstallMs ?? 150); if (ac.signal.aborted) throw new Error("aborted"); dl.done = Math.round(dl.total * i / 20); dl.rate = 41.6e6; }
        st.mockHave.add(key); delete st.downloads[key]; return true;
      }
      const files = await resolveFiles(m), dir = modelDir(key);
      dl.total = files.reduce((a, f) => a + f.size, 0);
      await fsp.mkdir(dir, {recursive: true});
      try { const fsStat = await fsp.statfs(dir), free = fsStat.bavail * fsStat.bsize; if (dl.total && free < dl.total + 5e8) throw new Error(`Not enough disk space: ${m.name} needs ${(dl.total / 1e9).toFixed(1)} GB and ${(free / 1e9).toFixed(1)} GB is free.`); } catch (e) { if (/disk space/.test(e.message)) throw e; }
      const names = [];
      for (const f of files){ dl.file = path.basename(f.path); names.push(await fetchFile(m, f, dir, dl, ac.signal)); }
      await fsp.writeFile(path.join(dir, "model.json"), JSON.stringify({key, repo: m.repo, files: names, size: dl.total, at: Date.now()}));
      delete st.downloads[key]; return true;
    })().catch(e => { dl.error = ac.signal.aborted ? "Paused. Press Install to pick up where it stopped." : String(e?.message || e); dl.rate = 0; return false; }).finally(() => { delete st.aborts[key]; delete st.jobs[key]; });
  }
  async function removeModel(key){
    if (st.running?.key === key) await stopModel();
    st.aborts[key]?.abort(); delete st.downloads[key]; st.mockHave.delete(key);
    await fsp.rm(modelDir(key), {recursive: true, force: true});   // for a model added by file path this removes only our note about it, never the player's file
    const i = cfg.custom.findIndex(m => m.key === key);
    if (i >= 0){ cfg.custom.splice(i, 1); await saveCfg(); }
  }
  async function addModel(b){
    const tier = TIER_ORDER.includes(b.tier) ? b.tier : null;
    if (b.path){
      const file = path.resolve(String(b.path));
      if (!/\.gguf$/i.test(file)) throw new HttpError(400, "That isn't a .gguf file.");
      let size; try { size = (await fsp.stat(file)).size; } catch { throw new HttpError(400, "No file at that path."); }
      const key = "file-" + sha(file).slice(0, 10), name = clean(b.name, 60) || path.basename(file).replace(/\.gguf$/i, "");
      await fsp.mkdir(modelDir(key), {recursive: true});
      await fsp.writeFile(path.join(modelDir(key), "model.json"), JSON.stringify({key, files: [file], size, at: Date.now()}));
      cfg.custom = cfg.custom.filter(m => m.key !== key).concat({key, tier: tier || tierForName(name), name, by: "a file on this computer", gb: +(size / 1e9).toFixed(1), note: "Added by you.", custom: true});
      await saveCfg(); return key;
    }
    const repo = String(b.repo || "").trim().replace(/^https?:\/\/huggingface\.co\//, "").replace(/\/+$/, "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new HttpError(400, "Name a Hugging Face repo as owner/name, for example bartowski/Llama-3.2-1B-Instruct-GGUF.");
    const key = "hf-" + repo.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 50), name = clean(b.name, 60) || repo.split("/")[1].replace(/-GGUF$/i, "");
    cfg.custom = cfg.custom.filter(m => m.key !== key).concat({key, tier: tier || tierForName(name), name, by: repo.split("/")[0], repo, pick: /^[\w.-]{1,24}$/.test(b.pick || "") ? b.pick : undefined, gb: 0, note: "Added by you.", custom: true});
    await saveCfg(); return key;
  }

  /* ---------- running a model ---------- */
  const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
  /* Where the engine is. In order: one named outright, the one shipped inside the app, one this station fetched earlier,
     one the player put in ~/.igloo/bin. If there is none, fetch the pinned build once (see engine.mjs). */
  const engineHome = path.join(home, "engine", (opts.enginePin || ENGINE).tag);
  function engineNow(){
    const named = opts.llamaBin || process.env.IGLOO_LLAMA_SERVER;
    if (named) return {bin: named, dir: path.isAbsolute(named) ? path.dirname(named) : ""};
    return findEngine([...(opts.engineDirs || []), engineHome, path.join(home, "bin")]);
  }
  function ensureEngine(){
    const have = engineNow(); if (have) return Promise.resolve(have);
    if (opts.engineFetch === false) return Promise.resolve({bin: "llama-server", dir: ""});   // whatever is on the PATH
    if (st.engineP) return st.engineP;
    const e = st.engine = {done: 0, total: 0, error: ""};
    return st.engineP = fetchEngine(engineHome, {base: opts.engineBase, pin: opts.enginePin, onProgress: (d, t) => { e.done = d; e.total = t; }})
      .then(r => { st.engine = null; return r; }, err => { e.error = err.message; throw new HttpError(502, err.message, "no_engine"); })
      .finally(() => { st.engineP = null; });
  }
  const engineEnv = dir => !dir ? process.env : {...process.env, ...(process.platform === "linux" ? {LD_LIBRARY_PATH: [dir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")} : {})};
  async function stopModel(){
    const run = st.running; st.running = null;
    if (!run?.child || run.child.exitCode !== null) return;
    run.child.kill();
    await Promise.race([once(run.child, "exit"), sleep(5000).then(() => { try { run.child.kill("SIGKILL"); } catch {} })]);
  }
  function runModel(key){
    if (st.running?.key === key) return Promise.resolve();
    if (st.starting) return st.starting.key === key ? st.startP : Promise.reject(new HttpError(409, "Another model is still starting."));
    st.starting = {key}; st.error = "";
    return st.startP = startModel(key).finally(() => { st.starting = null; st.startP = null; });
  }
  async function startModel(key){
    let child = null;
    try {
      await stopModel();
      if (key.startsWith("ext:")){
        await refreshExternal(true);
        const id = key.slice(4);
        if (!cfg.server?.url || !st.external.includes(id)) throw new HttpError(404, "Your model server doesn't list that model any more.");
        st.running = {key, name: id, kind: "server", url: cfg.server.url.replace(/\/+$/, ""), auth: cfg.server.key || "", model: id};
      } else {
        const m = catalog().find(x => x.key === key), inst = m && await installed(key);
        if (!inst) throw new HttpError(404, "That model isn't installed on this computer.");
        if (opts.mock) st.running = {key, name: m.name, kind: "mock", model: key};
        else {
          const eng = await ensureEngine();
          const p = await freePort(), file = path.isAbsolute(inst.files[0]) ? inst.files[0] : path.join(modelDir(key), inst.files[0]);
          // No -ngl: llama.cpp puts as many layers on the GPU as fit and the rest on the CPU, which is what we want on any machine.
          const args = ["-m", file, "--host", "127.0.0.1", "--port", String(p), "-c", String(m.ctx || 8192), "--jinja", "--no-webui", "--cors-origins", "localhost", ...(m.think ? ["--reasoning", "off", "--reasoning-effort", "low"] : []), ...(m.custom && Array.isArray(m.args) ? m.args : []), ...(opts.llamaArgs || [])];
          // The engine listens on a loopback port of its own. Without a key any web page could find that port and use the
          // engine directly, around pairing and everything else here. The key is new on every start and goes in the
          // environment, not on the command line where other programs can read it.
          const engineKey = crypto.randomBytes(24).toString("base64url");
          child = spawn(eng.bin, args, {stdio: ["ignore", "pipe", "pipe"], env: {...engineEnv(eng.dir), LLAMA_API_KEY: engineKey}});
          let log = ""; const keep = d => { log = (log + d).slice(-3000); };
          child.stdout.on("data", keep); child.stderr.on("data", keep);
          const failed = new Promise((_, rej) => {
            child.once("error", e => rej(new HttpError(500, e.code === "ENOENT" ? "Couldn't find the model engine (llama-server). Reinstall Igloo, or set IGLOO_LLAMA_SERVER to the path of llama-server." : `Couldn't start the model engine: ${e.message}`, "no_llama")));
            child.once("exit", code => rej(new HttpError(500, `${m.name} stopped while loading (exit ${code}). ${log.trim().split("\n").slice(-3).join(" ").slice(0, 400)}`)));
          });
          const healthy = (async () => {
            const until = Date.now() + (opts.startTimeout || 300000);
            while (Date.now() < until){
              try { if ((await fetch(`http://127.0.0.1:${p}/health`, {signal: AbortSignal.timeout(2000)})).ok) return; } catch {}
              await sleep(250);
            }
            throw new HttpError(504, `${m.name} took too long to load.`);
          })();
          failed.catch(() => {});
          await Promise.race([healthy, failed]);
          const run = st.running = {key, name: m.name, kind: "llama", url: `http://127.0.0.1:${p}/v1`, auth: engineKey, model: key, child, think: !!m.think, thinks: !!cfg.thinks[key], request: m.request};
          child.once("exit", code => { if (st.running === run){ st.running = null; st.error = `${m.name} stopped unexpectedly (exit ${code}).`; } });
        }
      }
      cfg.last = key; st.lastUse = Date.now(); saveCfg();
    } catch (e) {
      if (child && child.exitCode === null && !child.killed) try { child.kill(); } catch {}
      st.error = e.message; throw e;
    }
  }
  /* A game shouldn't need anyone to press Start: the first request starts the model used last (or the only one there is). */
  async function ensureRunning(){
    if (st.running) return;
    if (st.startP){ await st.startP.catch(() => {}); if (st.running) return; }
    const have = (await listModels()).filter(m => m.installed), pick = have.find(m => m.key === cfg.last) || have[0];
    if (!pick) throw new HttpError(503, "No model is installed on this computer yet. Open Igloo on it and finish setting up.", "no_model");
    await runModel(pick.key);
  }
  /* The app lives in the tray, so a model nobody is using shouldn't sit in memory. The next request starts it again. */
  timers.push(setInterval(() => {
    const run = st.running;
    if (run?.kind === "llama" && cfg.idleMin > 0 && !st.waiting && !st.starting && Date.now() - st.lastUse > cfg.idleMin * 60000){ st.idled = run.name; stopModel(); }
  }, opts.idleCheckMs || 30000));

  /* ---------- chat ---------- */
  /* One generation at a time: a GPU runs one stream well and two badly. Later requests wait their turn. */
  function enqueue(signal, fn){
    st.waiting++;
    const turn = st.queue.then(() => signal.aborted ? null : fn());
    st.queue = turn.catch(() => {});
    return turn.finally(() => { st.waiting--; });
  }
  /* How fast each model really is on this computer, from the replies it has given: a running average of tokens per second.
     The Models page shows it, and says so when a model is too slow to be pleasant. */
  let speedSaved = 0;
  function noteSpeed(run, tps, tokens, exact){
    if (!(tps > 0) || (!exact && tokens < 16)) return;   // without the engine's own timing, a few words say little about speed
    const old = cfg.speeds[run.key]; cfg.speeds[run.key] = +(old ? old * 0.7 + tps * 0.3 : tps).toFixed(1);
    if (Date.now() - speedSaved > 60000){ speedSaved = Date.now(); saveCfg(); }
  }
  const speedOf = (tokens, t0, first) => { const s = Math.max(0.05, (Date.now() - (first || t0)) / 1000); return +(tokens / s).toFixed(1); };
  /* A model seen thinking gets room for it from then on (remembered between starts), see THINK_ROOM. */
  function noteThinker(run){
    if (run.thinks) return;
    run.thinks = true;
    if (run.key && !cfg.thinks[run.key]){ cfg.thinks[run.key] = true; saveCfg(); }
  }
  async function upstream(body, signal, again = false){
    await ensureRunning();
    const run = st.running; st.lastUse = Date.now(); st.idled = "";
    const b = normalize(body, run, again ? THINK_ROOM[1] : run.thinks ? THINK_ROOM[0] : 0);
    if (run.kind === "mock") return {run, b, mock: mockText(b, st.mockN++)};
    const post = async () => {
      try { return await fetch(run.url + "/chat/completions", {method: "POST", headers: {"content-type": "application/json", ...(run.auth ? {authorization: "Bearer " + run.auth} : {})}, body: JSON.stringify(b), signal}); }
      catch (e) { if (signal.aborted) throw e; throw new HttpError(502, `Couldn't reach ${run.name}: ${e.message}`); }
    };
    // "none" asked of a model that thinks anyway: its thought is written for it (see NO_THOUGHT)
    const quick = b.reasoning_effort === "none" && run.thinks && !b.tools && b.messages.at(-1)?.role !== "assistant";
    if (quick) b.messages = [...b.messages, {role: "assistant", reasoning_content: NO_THOUGHT, content: ""}];
    let r = await post();
    if (!r.ok && quick && r.status < 502){ b.messages = b.messages.slice(0, -1); r = await post(); }   // an engine that can't continue a thought: ask the ordinary way
    if (r.status === 400 && b.reasoning_effort !== undefined){ delete b.reasoning_effort; r = await post(); }   // a model whose template has no such level: ask again without it rather than fail the game's call
    if (!r.ok) throw new HttpError(r.status === 400 ? 400 : 502, `${run.name} answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return {run, b, r};
  }
  // all thinking and no answer: the limit ran out before the model got to the point
  const thoughtOnly = c => !!c && c.finish_reason === "length" && !c.message?.content && !c.message?.tool_calls?.length && !!c.message?.reasoning_content;
  async function complete(body, signal){
    const t0 = Date.now(); let u = await upstream({...body, stream: false}, signal);
    if (u.mock !== undefined) return {id: "igloo-mock", object: "chat.completion", created: Math.floor(t0 / 1000), model: u.run.model, choices: [{index: 0, message: {role: "assistant", content: u.mock}, finish_reason: "stop"}], usage: {prompt_tokens: 0, completion_tokens: u.mock.split(/\s+/).length, extra: {decode_tokens_per_s: 60}}};
    let j = await u.r.json();
    if (thoughtOnly(j.choices?.[0])){ noteThinker(u.run); u = await upstream({...body, stream: false}, signal, true); j = await u.r.json(); }
    for (const c of j.choices || []) if (c.message && "reasoning_content" in c.message){ if (c.message.reasoning_content) noteThinker(u.run); delete c.message.reasoning_content; }
    if (j.usage){ j.usage.extra = {decode_tokens_per_s: j.timings?.predicted_per_second || speedOf(j.usage.completion_tokens || 0, t0), ...j.usage.extra}; noteSpeed(u.run, j.usage.extra.decode_tokens_per_s, j.usage.completion_tokens || 0, !!j.timings?.predicted_per_second); }
    return j;
  }
  async function streamTo(res, body, signal){
    const t0 = Date.now(); let u = await upstream({...body, stream: true}, signal);
    res.writeHead(200, {"content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no"});
    const send = o => res.write("data: " + JSON.stringify(o) + "\n\n");
    let tokens = 0, first = 0, sawUsage = false, tps = 0;
    if (u.mock !== undefined){
      for (const w of u.mock.split(/(?<=\s)/)){ if (signal.aborted) return; send({id: "igloo-mock", object: "chat.completion.chunk", model: u.run.model, choices: [{index: 0, delta: {content: w}, finish_reason: null}]}); tokens++; await sleep(opts.mockDelay ?? 15); }
      send({id: "igloo-mock", object: "chat.completion.chunk", model: u.run.model, choices: [{index: 0, delta: {}, finish_reason: "stop"}]});
    } else {
      /* Thinking is dropped from the stream. Until the first word of the answer nothing is passed on (a comment line
         keeps the connection awake), so a reply that turned out to be all thinking can be asked for again, once, with
         more room, and the game never knows. */
      for (let again = false; ; again = true){
        const dec = new TextDecoder(), held = []; let buf = "", said = false, thought = false, cut = false, quiet = 0;
        for await (const chunk of u.r.body){
          buf += dec.decode(chunk, {stream: true});
          let i;
          while ((i = buf.indexOf("\n")) >= 0){
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith("data:")) continue;
            const d = line.slice(5).trim(); if (!d || d === "[DONE]") continue;
            let ch; try { ch = JSON.parse(d); } catch { continue; }
            const c0 = ch.choices?.[0], dl = c0?.delta;
            if (dl && "reasoning_content" in dl){ if (dl.reasoning_content) thought = true; delete dl.reasoning_content; }
            if (ch.timings?.predicted_per_second) tps = ch.timings.predicted_per_second;
            if (dl?.content || dl?.tool_calls){ if (dl.content){ tokens++; first ||= Date.now(); } if (!said){ said = true; for (const h of held.splice(0)) send(h); } }
            if (c0?.finish_reason === "length" && !said) cut = true;
            if (!said){
              if (c0 && !dl?.role && !c0.finish_reason && !ch.usage){ if (Date.now() - quiet > 1000){ quiet = Date.now(); res.write(": thinking\n\n"); } continue; }   // nothing left in it but thinking
              held.push(ch); continue;
            }
            if (ch.usage){ sawUsage = true; ch.usage.extra = {decode_tokens_per_s: tps || speedOf(ch.usage.completion_tokens || tokens, t0, first), ...ch.usage.extra}; }
            send(ch);
          }
        }
        if (thought) noteThinker(u.run);
        if (!said && thought && cut && !again && !signal.aborted){ u = await upstream({...body, stream: true}, signal, true); continue; }
        for (const ch of held){ if (ch.usage){ sawUsage = true; ch.usage.extra = {decode_tokens_per_s: tps || speedOf(ch.usage.completion_tokens || tokens, t0, first), ...ch.usage.extra}; } send(ch); }
        break;
      }
    }
    if (!sawUsage) send({object: "chat.completion.chunk", choices: [], usage: {completion_tokens: tokens, extra: {decode_tokens_per_s: tps || speedOf(tokens, t0, first)}}});
    if (u.mock === undefined) noteSpeed(u.run, tps || speedOf(tokens, t0, first), tokens, !!tps);
    res.write("data: [DONE]\n\n"); res.end();
  }

  /* ---------- pairing and devices ---------- */
  const lanUrls = () => lanAddresses().map(a => `http://${a}:${port}`);
  /* ---------- the phone's tunnel ---------- */
  const tunnelHome = path.join(home, "tunnel", (opts.tunnelPin || TUNNEL).tag), tunnelConf = path.join(home, "tunnel.conf");
  let tunnelPort = 0, tunnelChild = null, tunnelGen = 0;
  function tunnelBinNow(){
    const named = opts.tunnelBin || process.env.IGLOO_WIREPROXY;
    return named ? {bin: named} : findTunnel([...(opts.tunnelDirs || []), tunnelHome, path.join(home, "bin")]);
  }
  function ensureTunnelBin(){
    const have = tunnelBinNow(); if (have) return Promise.resolve(have);
    if (opts.tunnelFetch === false) return Promise.resolve({bin: "wireproxy"});   // whatever is on the PATH
    if (st.tunnelP) return st.tunnelP;
    const f = st.tunnel.fetch = {done: 0, total: 0};
    return st.tunnelP = fetchTunnel(tunnelHome, {base: opts.tunnelBase, pin: opts.tunnelPin, onProgress: (d, t) => { f.done = d; f.total = t; }})
      .finally(() => { st.tunnel.fetch = null; st.tunnelP = null; });
  }
  const udpFree = p => new Promise(res => { const u = dgram.createSocket("udp4"); u.once("error", () => res(0)); u.bind(p, () => { const got = u.address().port; u.close(() => res(got)); }); });
  async function stopTunnelProc(){
    const c = tunnelChild; tunnelChild = null; st.tunnel.running = false;
    if (!c || c.exitCode !== null) return;
    c.kill();
    await Promise.race([once(c, "exit"), sleep(3000).then(() => { try { c.kill("SIGKILL"); } catch {} })]);
  }
  /* Start this computer's end of the tunnel with the current list of phones. It can't take a new phone while running,
     so a change restarts it; phones that are connected reconnect by themselves within a few seconds. */
  async function syncTunnel(){
    const gen = ++tunnelGen, t = cfg.tunnel;
    await stopTunnelProc();
    const n = t.peers.length;   // forget phones that were shown a profile and never finished pairing
    t.peers = t.peers.filter(p => p.device || p.id === st.pair?.peer?.id || Date.now() - p.at < 15 * 60000);
    if (n !== t.peers.length) saveCfg();
    st.tunnel.error = "";
    if (!t.on || !t.peers.length || gen !== tunnelGen) return;
    if (opts.mock && !opts.tunnelBin){ st.tunnel.running = true; return; }
    try {
      const bin = (await ensureTunnelBin()).bin; if (gen !== tunnelGen) return;
      await fsp.writeFile(tunnelConf, serverConf({privateKey: t.privateKey, port: t.port, peers: t.peers, target: `127.0.0.1:${tunnelPort}`}), {mode: 0o600});
      const child = tunnelChild = spawn(bin, ["-c", tunnelConf], {stdio: ["ignore", "ignore", "pipe"]});
      let log = ""; child.stderr.on("data", d => { log = (log + d).slice(-2000); });
      const gone = why => { if (tunnelChild === child){ tunnelChild = null; st.tunnel.running = false; st.tunnel.error = why; } };
      child.once("error", e => gone(e.code === "ENOENT" ? "Couldn't find the WireGuard helper (wireproxy). Reinstall Igloo, or set IGLOO_WIREPROXY to its path." : `Couldn't start the WireGuard helper: ${e.message}`));
      child.once("exit", code => gone(`The WireGuard helper stopped (exit ${code}). ${log.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`));
      st.tunnel.running = true;
    } catch (e) { st.tunnel.error = e.message; }
  }
  async function setTunnel(on, b = {}){
    const t = cfg.tunnel;
    if (on){
      if (!isKey(t.privateKey)){ const k = wgKeys(); t.privateKey = k.privateKey; t.publicKey = k.publicKey; }
      if (!t.port) t.port = opts.tunnelPort || await udpFree(7718) || await udpFree(0);   // kept from then on: the phones' profiles name it
      if (!tunnelPort) tunnelPort = (await listen("127.0.0.1", 0, true)).address().port;
    }
    if (typeof b.host === "string"){
      const h = b.host.trim();
      if (h && !cleanEndpoint(h, t.port || 7718)) throw new HttpError(400, "That doesn't look like an address. Use your home's public address or a dynamic-DNS name, for example myhome.duckdns.org.");
      t.host = h;
    }
    if (typeof b.away === "boolean") t.away = b.away;
    const was = t.on; t.on = !!on; await saveCfg();
    if (was !== t.on || (t.on && !st.tunnel.running)) await syncTunnel();   // a setting that doesn't touch the tunnel leaves connected phones alone
    syncAway();
  }
  /* Away from home: the phone needs an address it can reach from anywhere. Either the player gives one (they forwarded
     the port themselves, or have a dynamic-DNS name), or the router is asked to forward the tunnel's port. */
  let awayMap = null, awayTimer = null, awayGen = 0;
  async function syncAway(){
    const gen = ++awayGen, t = cfg.tunnel; clearTimeout(awayTimer);
    const again = s => { awayTimer = setTimeout(syncAway, s * 1000); awayTimer.unref?.(); };
    if (!t.on || !t.away || t.host || opts.mock){
      const m = awayMap; awayMap = null; m?.close();
      st.away = !t.on || !t.away ? {state: "off", address: "", via: "", error: ""}
        : t.host ? {state: "open", address: cleanEndpoint(t.host, t.port), via: "manual", error: ""}
        : {state: "open", address: `203.0.113.7:${t.port}`, via: "upnp", error: ""};   // demo mode: an address reserved for examples
      return;
    }
    if (st.away.state !== "open") st.away = {state: "trying", address: "", via: "", error: ""};
    try {
      const m = await openPort(t.port, {name: "Igloo", ...opts.portmap});
      if (gen !== awayGen) return void m.close();
      awayMap = m;
      st.away = isPublicIp(m.address) ? {state: "open", address: `${m.address}:${m.port}`, via: m.via, error: ""}
        : {state: "failed", address: "", via: m.via, error: "Your router opened the port, but your internet provider shares one public address between many customers, so a phone can't reach this computer from outside. Ask the provider for a public address."};
      again(Math.max(60, (m.lifetime || 3600) / 2));
    } catch (e) { if (gen === awayGen){ st.away = {state: "failed", address: "", via: "", error: e.message}; again(900); } }
  }
  const endpoints = () => { const lan = lanAddresses()[0]; return {home: lan ? `${lan}:${cfg.tunnel.port}` : "", away: st.away.state === "open" ? st.away.address : ""}; };

  /* A code to type, and a link that carries a longer one-time key for the phone's camera. The key rides in the link's
     fragment, which browsers never send to a server; the phone's page posts it back here to pair.
     With WireGuard there is one step before that: the phone gets its own key pair and address, shown once as a QR code
     for the WireGuard app. Its private key is made here, shown, and not kept. */
  async function pairStart(b = {}){
    const via = b.via === "wireguard" ? "wireguard" : "wifi";
    if (via === "wifi" && b.lan === true && !cfg.lan) await setLan(true);
    const p = st.pair = {code: String(crypto.randomInt(0, 1e6)).padStart(6, "0"), key: crypto.randomBytes(16).toString("base64url"), expires: Date.now() + (via === "wireguard" ? 15 : 5) * 60000, tries: 0, via};
    if (via === "wireguard"){
      if (!cfg.tunnel.on) await setTunnel(true);
      const n = freeAddress(cfg.tunnel.peers); if (!n) throw new HttpError(409, "Too many phones are paired. Remove one first.");
      const k = wgKeys();
      p.peer = {id: crypto.randomBytes(6).toString("hex"), name: "", publicKey: k.publicKey, psk: wgPreshared(), n, at: Date.now(), device: ""}; p.privateKey = k.privateKey;
      cfg.tunnel.peers.push(p.peer); await saveCfg(); await syncTunnel();
    }
    return pairInfo();
  }
  function pairInfo(){
    const p = st.pair; if (!p) return null;
    const out = {code: p.code, expires: p.expires, via: p.via, lan: cfg.lan};
    if (p.via === "wifi"){
      const urls = cfg.lan ? lanUrls() : [], link = urls[0] ? `${urls[0]}/#pair=${p.key}` : "";
      return {...out, urls, link, qr: link ? qrSvg(link) : ""};
    }
    const link = `${TUNNEL_URL}/#pair=${p.key}`, ep = endpoints();
    const profile = (where, endpoint) => { const conf = phoneConf({privateKey: p.privateKey, n: p.peer.n, psk: p.peer.psk, serverPublic: cfg.tunnel.publicKey, endpoint}); return {where, endpoint, conf, qr: qrSvg(conf)}; };
    return {...out, urls: [TUNNEL_URL], link, qr: qrSvg(link), wg: {url: TUNNEL_URL, error: st.tunnel.error, profiles: [...(ep.home ? [profile("home", ep.home)] : []), ...(ep.away ? [profile("away", ep.away)] : [])]}};
  }
  async function pair(b, origin, tunnel){
    const p = st.pair;
    if (!p || Date.now() > p.expires){ st.pair = null; throw new HttpError(410, "There's no pairing code waiting. On your computer, open Igloo, go to Models and press Add a phone.", "no_code"); }
    if (p.via === "wireguard" && !tunnel) throw new HttpError(403, "This code is for a phone connected with WireGuard. Switch the tunnel on in the WireGuard app first.", "tunnel_only");
    const byKey = typeof b.key === "string" && b.key.length > 0;
    const got = byKey ? Buffer.from(sha(b.key)) : Buffer.from(String(b.code ?? "").replace(/\D/g, "").padEnd(6, "x").slice(0, 6)), want = Buffer.from(byKey ? sha(p.key) : p.code);
    if (!crypto.timingSafeEqual(got, want)){
      if (++p.tries >= 5) st.pair = null;
      throw new HttpError(401, byKey ? "That pairing link has expired. Scan a new code from your computer." : st.pair ? "That code doesn't match. Check the six digits on your computer." : "Too many wrong tries. Make a new code on your computer.", "bad_code");
    }
    st.pair = null;   // a code pairs one device
    const token = crypto.randomBytes(32).toString("base64url");
    const device = {id: crypto.randomBytes(6).toString("hex"), name: clean(b.name, 40) || "A device", hash: sha(token), at: Date.now(), last: Date.now(), origin: clean(origin, 80)};
    if (p.peer){ device.peer = p.peer.id; p.peer.device = device.id; p.peer.name = device.name; }   // this phone's WireGuard key and its place in the app now go together
    cfg.devices.push(device); await saveCfg();
    return {token, device: {id: device.id, name: device.name}, station: cfg.name};
  }
  /* Removing a device takes its WireGuard key with it: the phone can no longer reach this computer at all. */
  async function removeDevice(id){
    const d = cfg.devices.find(x => x.id === id);
    cfg.devices = cfg.devices.filter(x => x.id !== id);
    const n = cfg.tunnel.peers.length; cfg.tunnel.peers = cfg.tunnel.peers.filter(x => x.device !== id && x.id !== d?.peer);
    await saveCfg();
    if (n !== cfg.tunnel.peers.length) await syncTunnel();
  }

  /* ---------- first run: look at the computer, fetch the right model, start it ---------- */
  async function hardware(){
    if (st.hw) return st.hw;
    if (opts.hardware) return st.hw = opts.hardware;
    const eng = opts.mock ? null : engineNow();
    return st.hw = await detectHardware(eng?.bin, {env: engineEnv(eng?.dir || "")});
  }
  const appInfo = () => { let a = {}; try { a = opts.app?.info() || {}; } catch {} return {shell: !!opts.app, version: VERSION, engine: ENGINE.tag, idleMin: cfg.idleMin, ...a, updates: cfg.updates !== false}; };
  async function appSet(b){
    if (typeof b.updates === "boolean") cfg.updates = b.updates;
    if (Number.isFinite(b.idleMin) && b.idleMin >= 0 && b.idleMin <= 720) cfg.idleMin = Math.round(b.idleMin);
    await saveCfg();
    if (opts.app) await opts.app.set({autostart: typeof b.autostart === "boolean" ? b.autostart : undefined, updates: typeof b.updates === "boolean" ? b.updates : undefined, install: b.install === true, check: b.check === true});
  }
  async function setupInfo(){
    const hw = await hardware();
    return {hardware: {...hw, summary: describeHardware(hw)}, recommend: recommend(hw, catalog(), TIER_ORDER), done: !!cfg.setup.done, state: st.setup, app: appInfo()};
  }
  const whenIdle = async () => { for (let i = 0; i < 1200 && st.waiting; i++) await sleep(500); };
  /* One press does all of it: settings, engine, a small model to start playing on, then the best one this computer can run.
     Pressing it again after a pause or a failure carries on from where things stopped. */
  function setupStart(b = {}){
    if (st.setupP) return st.setupP;
    st.setup = {phase: "engine", pick: "", starter: "", error: ""};
    const need = async key => { if (await installed(key)) return; if (!(await install(key))) throw new Error(st.downloads[key]?.error || "The download stopped."); };
    return st.setupP = (async () => {
      if (typeof b.phone === "boolean") await setTunnel(b.phone);
      if (typeof b.lan === "boolean") await setLan(b.lan);
      await appSet({autostart: b.autostart, updates: b.updates});
      if (cfg.tunnel.on && !opts.mock) ensureTunnelBin().catch(() => {});   // so adding a phone later is instant
      if (!opts.mock) await ensureEngine();
      st.hw = null;   // with the engine here, ask it about the GPU
      const rec = recommend(await hardware(), catalog(), TIER_ORDER);
      const pick = st.setup.pick = catalog().find(m => m.key === b.model && m.repo)?.key || rec.best;
      if (pick !== rec.starter && b.quick !== false && !(await installed(pick))){
        st.setup.starter = rec.starter; st.setup.phase = "starter";
        await need(rec.starter);
        if (!st.running) await runModel(rec.starter);
      }
      st.setup.phase = "model"; await need(pick);
      st.setup.phase = "switch"; await whenIdle(); await runModel(pick);
      cfg.setup = {done: true, at: Date.now(), model: pick}; await saveCfg(); st.setup.phase = "done";   // said only once it is on disk
    })().catch(e => { st.setup.error = String(e?.message || e); st.setup.phase = "stopped"; }).finally(() => { st.setupP = null; });
  }

  /* ---------- library: carts and single-file games kept on this computer ---------- */
  const libFile = id => path.join(libDir, id + ".json");
  async function libList(){
    const out = [];
    for (const f of await fsp.readdir(libDir)){
      if (!f.endsWith(".json")) continue;
      try { const o = JSON.parse(await fsp.readFile(path.join(libDir, f), "utf8")); out.push({id: o.id, kind: o.kind, title: o.title, at: o.at, bytes: o.bytes}); } catch {}
    }
    return out.sort((a, b) => b.at - a.at);
  }
  async function libPut(b){
    const id = String(b.id || ""), kind = b.kind === "game" ? "game" : "cart";
    if (!ID.test(id)) throw new HttpError(400, "A library id is letters, digits, dashes and underscores.");
    const item = kind === "game" ? {html: String(b.html || "")} : {cart: b.cart};
    if (kind === "game" ? !item.html.trim() : !item.cart || typeof item.cart !== "object") throw new HttpError(400, kind === "game" ? "A game needs its html." : "A cart needs its cart object.");
    const o = {id, kind, title: clean(b.title, 80) || id, meta: b.meta && typeof b.meta === "object" ? b.meta : {}, ...item, at: Date.now()};
    o.bytes = Buffer.byteLength(JSON.stringify(item));
    await fsp.writeFile(libFile(id), JSON.stringify(o));
    return {id, kind, title: o.title, at: o.at, bytes: o.bytes};
  }

  /* ---------- http ---------- */
  // What a game may want to know about the model that is running: how capable (tier) and how much it can read at once (context, in tokens).
  const runInfo = () => { const r = st.running, m = r && r.kind !== "server" ? catalog().find(x => x.key === r.key) : null; return r ? {tier: m?.tier || cfg.tiers[r.key] || tierForName(r.name), context: m ? m.ctx || 8192 : 0} : {tier: null, context: 0}; };
  const status = () => ({app: "igloo-station", version: VERSION, name: cfg.name, mock: !!opts.mock,
    setup: {done: !!cfg.setup.done, ...st.setup}, engine: st.engine, idled: st.idled || "", devices: cfg.devices.length,
    running: st.running ? {key: st.running.key, name: st.running.name, kind: st.running.kind} : null, starting: st.starting?.key || null, error: st.error,
    downloads: st.downloads, waiting: st.waiting, last: cfg.last, lan: {on: cfg.lan, urls: cfg.lan ? lanUrls() : []}, server: cfg.server?.url || "",
    tps: st.running ? cfg.speeds[st.running.key] || 0 : 0, phone: cfg.lan || cfg.tunnel.on,
    tunnel: {on: cfg.tunnel.on, running: st.tunnel.running, error: st.tunnel.error, fetch: st.tunnel.fetch, port: cfg.tunnel.port, url: TUNNEL_URL, phones: cfg.tunnel.peers.filter(p => p.device).length,
      host: cfg.tunnel.host, away: {on: cfg.tunnel.away, ...st.away}}});
  const ownHosts = () => new Set(["127.0.0.1", "localhost", "[::1]", ...lanAddresses(), os.hostname().toLowerCase(), os.hostname().toLowerCase().replace(/\.local$/, "") + ".local", ...(opts.hosts || [])]);
  const sendJson = (res, code, o) => { if (res.headersSent){ res.end(); return; } const s = JSON.stringify(o); res.writeHead(code, {"content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(s), "x-content-type-options": "nosniff"}); res.end(s); };
  async function readJson(req, max = 4e6){
    const parts = []; let n = 0;
    for await (const c of req){ n += c.length; if (n > max) throw new HttpError(413, "That request is too large."); parts.push(c); }
    if (!n) return {};
    try { const o = JSON.parse(Buffer.concat(parts).toString("utf8")); if (!o || typeof o !== "object") throw 0; return o; } catch { throw new HttpError(400, "The request body must be JSON."); }
  }
  function pageFile(){
    if (opts.page) return path.resolve(opts.page);
    const live = path.join(root, "index.html");
    try { if (fs.readFileSync(live, "utf8").includes("stationBoot")) return live; } catch {}
    return path.join(root, "dev.html");   // until the desktop support is promoted to the live page
  }
  /* The page, with two changes for the app: its fonts come from this computer instead of Google's servers, and it
     starts out in the app's own look (body.app) instead of switching to it a moment after loading. */
  const fontsDir = opts.fonts || path.join(HERE, "fonts"), ownFonts = fs.existsSync(path.join(fontsDir, "fonts.css"));
  const adminKey = crypto.randomBytes(24).toString("base64url");
  const PAGE_HEADERS = {"content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY", "referrer-policy": "no-referrer"};
  async function sendPage(res, withKey, local){
    let html; try { html = await fsp.readFile(pageFile(), "utf8"); } catch { throw new HttpError(404, "Not found."); }
    if (ownFonts) html = html.replace(/<link rel="preconnect"[^>]*>/g, "").replace(/<link href="https:\/\/fonts\.googleapis\.com[^>]*>/, '<link href="/fonts/fonts.css" rel="stylesheet">');
    if (withKey) html = html.replace("<head>", `<head>\n<meta name="igloo-admin" content="${adminKey}">`);
    const data = Buffer.from(html.replace("<body>", '<body class="app">'));
    res.writeHead(200, {"content-type": TYPES[".html"], "cache-control": "no-store", "content-length": data.length, "x-content-type-options": "nosniff", ...PAGE_HEADERS, ...(local ? {"cross-origin-opener-policy": "same-origin"} : {})});   // browsers only honour that last one on this computer's own address
    res.end(data);
  }
  async function sendFile(res, file, headers = {}){
    let data; try { data = await fsp.readFile(file); } catch { throw new HttpError(404, "Not found."); }
    res.writeHead(200, {"content-type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-store", "content-length": data.length, "x-content-type-options": "nosniff", ...headers});
    res.end(data);
  }

  async function handle(req, res, tunnel){
    const url = new URL(req.url, "http://station"), p = decodeURIComponent(url.pathname), method = req.method;
    const origin = req.headers.origin || "", host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
    if (tunnel ? host !== TUN_HOST : !ownHosts().has(host)) throw new HttpError(421, "This station doesn't answer to that host name.");   // stops DNS rebinding
    // `tunnel` is set by the listener a request came in on, never by anything in the request
    const loop = !tunnel && LOOPBACK.has(req.socket.remoteAddress), own = !!origin && (tunnel ? origin === TUNNEL_URL : [...ownHosts()].some(h => origin === `http://${h}:${port}`));
    const localDev = !!origin && !own && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
    const allowed = !!origin && !own && (localDev || webOrigins.has(origin));
    if (allowed){
      res.setHeader("access-control-allow-origin", origin); res.setHeader("vary", "origin");
      res.setHeader("access-control-allow-headers", "authorization, content-type");
      res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("access-control-allow-private-network", "true"); res.setHeader("access-control-max-age", "600");
    }
    if (method === "OPTIONS"){ res.writeHead(allowed || own || !origin ? 204 : 403); return res.end(); }
    if (origin && !own && !allowed) throw new HttpError(403, "This site isn't allowed to use the station.");

    const site = req.headers["sec-fetch-site"], token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "")?.[1];
    const device = token ? cfg.devices.find(d => d.hash === sha(token)) : null;
    /* Who is asking.
       admin: the app's own page on this computer. It proves it with the key that was written into the page when the
              player opened it here (see below); being on this computer is not enough, or any page or program that can
              make a local request would be admin.
       play:  a paired device, a page on this computer's localhost, or a local program (a game engine calling /ask).
       none:  everyone else. */
    const here = loop && (!origin || own) && (!site || site === "same-origin" || site === "none"), key = req.headers["x-igloo-admin"];
    const level = here && typeof key === "string" && same(key, adminKey) ? "admin" : device ? "play" : here || (loop && localDev) ? "play" : "none";
    if (device && Date.now() - device.last > 60000){ device.last = Date.now(); saveCfg(); }
    const need = l => {
      if (l === "admin" && level !== "admin") throw new HttpError(403, "Only Igloo on the computer itself can do that.", "admin_only");
      if (l === "play" && level === "none") throw new HttpError(401, "Pair this device with your computer first.", "pair");
    };
    const ok = (o = {ok: true}) => sendJson(res, 200, o);

    /* the page and its files */
    if (method === "GET" || method === "HEAD"){
      /* The page gets the admin key only when the player themselves opened it on this computer: the address typed, a
         bookmark, the app's own window, a reload from the toolbar (the browser marks all of these "none"). A page
         opened or reloaded by another site or by a script gets no key and can play but not manage. */
      if (p === "/" || p === "/index.html" || p === "/dev.html") return sendPage(res, loop && LOCAL_HOSTS.has(host) && site === "none" && (req.headers["sec-fetch-dest"] || "document") === "document", loop && LOCAL_HOSTS.has(host));
      const font = /^\/fonts\/([\w-]+\.(?:woff2|css|txt))$/.exec(p);
      if (font) return sendFile(res, path.join(fontsDir, font[1]), {"cache-control": "max-age=86400"});
      if (p === "/sdk/igloo.js") return sendFile(res, path.join(root, "sdk", "igloo.js"), allowed ? {} : {"access-control-allow-origin": "*"});
      const m = /^\/(games|community)\/([\w.\-/]+)$/.exec(p);
      if (m && !p.includes("..")) return sendFile(res, path.join(root, m[1], m[2]), {"content-security-policy": "sandbox allow-scripts allow-forms allow-modals"});   // game files never run with this origin's rights
    }

    /* the game interface */
    if (p === "/v1/models" && method === "GET"){
      need("play");
      const list = await listModels();
      return ok({object: "list", data: list.filter(m => m.installed).sort((a, b) => b.running - a.running).map(m => ({id: m.key, object: "model", owned_by: "igloo", name: m.name, tier: m.tier, ready: m.running}))});
    }
    if (p === "/v1/chat/completions" && method === "POST"){
      need("play");
      const body = await readJson(req), ac = new AbortController();
      res.on("close", () => { if (!res.writableEnded) ac.abort(); });
      try { return await enqueue(ac.signal, async () => body.stream ? streamTo(res, body, ac.signal) : ok(await complete(body, ac.signal))); }
      catch (e) { if (ac.signal.aborted) return; throw e; }
    }
    if (p === "/ask" && method === "POST"){
      // The shortest way in: {"prompt": "...", "system": "...", "schema": {...}} -> {"text": "...", "data": {...}}
      need("play");
      const b = await readJson(req), ac = new AbortController();
      res.on("close", () => { if (!res.writableEnded) ac.abort(); });
      const prompt = String(b.prompt ?? b.user ?? "").trim();
      if (!prompt) throw new HttpError(400, 'Send {"prompt": "..."}.');
      const messages = [...(b.system ? [{role: "system", content: String(b.system)}] : []), ...(Array.isArray(b.history) ? b.history : []), {role: "user", content: prompt}];
      const body = {messages, max_tokens: Number.isFinite(+b.max_tokens) ? +b.max_tokens : 200, temperature: Number.isFinite(+b.temperature) ? +b.temperature : b.schema ? 0.2 : 0.8, ...(b.schema ? {response_format: {type: "json_object", schema: b.schema}} : {})};
      try {
        const j = await enqueue(ac.signal, () => complete(body, ac.signal)); if (!j) return;
        const text = String(j.choices?.[0]?.message?.content ?? "").trim();
        let data; if (b.schema){ try { data = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); } catch { data = null; } }
        return ok({text, ...(b.schema ? {data} : {}), model: st.running?.name || "", tokens: j.usage?.completion_tokens || 0});
      } catch (e) { if (ac.signal.aborted) return; throw e; }
    }

    /* the station's own interface */
    if (p === "/igloo/hello" && method === "GET") return ok({app: "igloo-station", version: VERSION, name: cfg.name, level, device: device ? {id: device.id, name: device.name} : null, running: st.running?.name || null, ...runInfo()});
    if (p === "/igloo/pair" && method === "POST") return ok(await pair(await readJson(req), origin, !!tunnel));
    if (p === "/igloo/status" && method === "GET"){ need("play"); return ok(status()); }
    if (p === "/igloo/models" && method === "GET"){ need("play"); return ok({tiers: TIERS, order: TIER_ORDER, models: await listModels(), status: status()}); }
    if (p === "/igloo/run" && method === "POST"){ need("play"); await runModel(String((await readJson(req)).key || "")); return ok(status()); }
    if (p === "/igloo/library" && method === "GET"){ need("play"); return ok({items: await libList()}); }
    const lib = /^\/igloo\/library\/([^/]+)$/.exec(p);
    if (lib && method === "GET"){ need("play"); if (!ID.test(lib[1])) throw new HttpError(404, "Not found."); try { return ok(JSON.parse(await fsp.readFile(libFile(lib[1]), "utf8"))); } catch { throw new HttpError(404, "That isn't in the library."); } }

    if (p.startsWith("/igloo/")){
      need("admin");
      if (p === "/igloo/stop" && method === "POST"){ await stopModel(); return ok(status()); }
      if (p === "/igloo/pair/start" && method === "POST") return ok(await pairStart(await readJson(req)));
      if (p === "/igloo/pair/start" && method === "GET") return ok({pair: st.pair && Date.now() < st.pair.expires ? pairInfo() : null});
      if (p === "/igloo/tunnel" && method === "POST"){ const b = await readJson(req); await setTunnel(typeof b.on === "boolean" ? b.on : cfg.tunnel.on, b); return ok(status()); }
      if (p === "/igloo/setup" && method === "GET") return ok(await setupInfo());
      if (p === "/igloo/setup" && method === "POST"){
        const b = await readJson(req);
        if (b.skip === true){ cfg.setup = {done: true, at: Date.now(), model: ""}; await saveCfg(); } else setupStart(b);
        return ok(status());
      }
      if (p === "/igloo/app" && method === "GET") return ok(appInfo());
      if (p === "/igloo/app" && method === "POST"){ await appSet(await readJson(req)); return ok(appInfo()); }
      if (p === "/igloo/devices" && method === "GET") return ok({devices: cfg.devices.map(d => ({id: d.id, name: d.name, at: d.at, last: d.last, origin: d.origin, via: d.peer ? "wireguard" : "wifi"}))});
      const dev = /^\/igloo\/devices\/([0-9a-f]+)$/.exec(p);
      if (dev && method === "DELETE"){ await removeDevice(dev[1]); return ok(); }
      if (p === "/igloo/lan" && method === "POST"){ await setLan(!!(await readJson(req)).on); return ok(status()); }
      if (p === "/igloo/name" && method === "POST"){ cfg.name = clean((await readJson(req)).name, 40) || cfg.name; await saveCfg(); return ok(status()); }
      if (p === "/igloo/server" && method === "POST"){
        const b = await readJson(req), u = String(b.url || "").trim().replace(/\/+$/, "");
        if (u && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(u)) throw new HttpError(400, "That doesn't look like a server address. Ollama's is http://localhost:11434/v1.");
        if (st.running?.kind === "server") await stopModel();
        cfg.server = u ? {url: u, key: clean(b.key, 200)} : null; await saveCfg(); await refreshExternal(true);
        if (u && !st.external.length) throw new HttpError(502, `Saved, but ${u} didn't list any models. Is it running?`, "no_models");
        return ok({models: st.external});
      }
      if (p === "/igloo/tier" && method === "POST"){ const b = await readJson(req); if (TIER_ORDER.includes(b.tier) && typeof b.key === "string"){ cfg.tiers[b.key] = b.tier; await saveCfg(); } return ok(); }
      if (p === "/igloo/models/install" && method === "POST"){ install(String((await readJson(req)).key || "")); return ok(status()); }
      if (p === "/igloo/models/pause" && method === "POST"){ st.aborts[String((await readJson(req)).key || "")]?.abort(); return ok(status()); }
      if (p === "/igloo/models/add" && method === "POST") return ok({key: await addModel(await readJson(req))});
      const mod = /^\/igloo\/models\/([^/]+)$/.exec(p);
      if (mod && method === "DELETE"){ if (!ID.test(mod[1])) throw new HttpError(404, "Unknown model."); await removeModel(mod[1]); return ok(status()); }
      if (p === "/igloo/library" && method === "POST") return ok(await libPut(await readJson(req, 3e6)));
      if (lib && method === "DELETE"){ if (ID.test(lib[1])) await fsp.rm(libFile(lib[1]), {force: true}); return ok(); }
    }
    throw new HttpError(404, "Not found. Games use POST /v1/chat/completions, GET /v1/models, or POST /ask.");
  }
  const listener = (req, res, tunnel) => handle(req, res, tunnel).catch(e => {
    if (!(e instanceof HttpError)) console.error("station:", e);
    if (res.headersSent) return res.end();
    sendJson(res, e.status || 500, {error: {message: e instanceof HttpError ? e.message : "Something went wrong inside the station.", code: e.code || "error"}});
  });

  /* The page is always reachable on this computer. Other devices can reach it only while phone play is on. */
  const listen = (hostName, p, tunnel) => new Promise((res, rej) => { const s = http.createServer((req, r) => listener(req, r, tunnel)); s.once("error", rej); s.listen(p, hostName, () => { servers.push(s); res(s); }); });
  let lanServers = [];
  async function setLan(on){
    for (const s of lanServers){ s.closeAllConnections?.(); await new Promise(r => s.close(r)); servers.splice(servers.indexOf(s), 1); }
    lanServers = [];
    if (on) for (const a of lanAddresses()){ try { lanServers.push(await listen(a, port)); } catch (e) { console.error(`station: couldn't listen on ${a}:${port}`, e.message); } }
    cfg.lan = on && lanServers.length > 0; await saveCfg();
  }
  port = (await listen("127.0.0.1", opts.port ?? DEFAULT_PORT)).address().port;
  if (opts.lan ?? cfg.lan) await setLan(true);
  if (cfg.tunnel.on) await setTunnel(true).catch(e => { st.tunnel.error = e.message; });
  if (opts.catalogUrl){ refreshCatalog(); timers.push(setInterval(refreshCatalog, 24 * 3600000)); }
  for (const t of timers) t.unref?.();

  return {
    port, url: `http://127.0.0.1:${port}`, adminKey, home, cfg, state: st, status, listModels, runModel, stopModel, install, pairStart, setLan, setTunnel, lanUrls, setupStart, setupInfo, refreshCatalog, ensureEngine,
    async close(){
      for (const t of timers) clearInterval(t);
      for (const a of Object.values(st.aborts)) a.abort();
      clearTimeout(awayTimer); awayGen++; tunnelGen++; await awayMap?.close(); await stopTunnelProc();
      await stopModel();
      for (const s of servers){ s.closeAllConnections?.(); await new Promise(r => s.close(r)); }
      await writing;
    }
  };
}

/* node desktop/station.mjs [--port 7717] [--lan] [--mock] [--fresh] [--home DIR] [--page FILE] */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)){
  const a = process.argv.slice(2), val = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const station = await createStation({port: val("--port") ? +val("--port") : undefined, lan: a.includes("--lan") || undefined, mock: a.includes("--mock"), mockFresh: a.includes("--fresh"), home: val("--home"), page: val("--page"), catalogUrl: a.includes("--mock") ? "" : CATALOG_URL});
  console.log(`Igloo is running at ${station.url}${station.cfg.lan ? "\nOn your phone (same Wi-Fi): " + station.lanUrls().join("  ") : ""}`);
  const stop = async () => { await station.close(); process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
}
