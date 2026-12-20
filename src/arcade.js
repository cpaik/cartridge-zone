/* ---------- uploaded games: any HTML game, talking to the local model through an OpenAI-compatible API ---------- */
const CDN_RE = /https:\/\/(cdn\.jsdelivr\.net|unpkg\.com|esm\.sh|cdnjs\.cloudflare\.com|fonts\.googleapis\.com)\//i;
const GAME_CSP_STRICT = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; media-src data: blob:; connect-src 'none'; worker-src blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const GAME_CSP_CDN = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net https://unpkg.com https://esm.sh https://cdnjs.cloudflare.com; style-src 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; font-src data: https://fonts.gstatic.com; img-src data: blob:; media-src data: blob:; connect-src 'none'; worker-src blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const MAX_GAME = 5 * 1024 * 1024;
const gameUsesCdn = html => CDN_RE.test(String(html || ""));

/* Runs inside the game's frame. Answers fetch() calls to the OpenAI API path from the player's in-browser model. */
const SHIM = `(() => {
  // No peer connections from a game: they are a way out to the network that the frame's policy does not cover. (Best effort;
  // a browser gives a page no switch that turns WebRTC off for good.)
  for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "WebTransport"]) try { Object.defineProperty(window, k, {value:undefined, writable:false, configurable:false}); } catch (e) {}
  const BASE = [/^https?:\\/\\/api\\.openai\\.com\\/v1\\//, /^https?:\\/\\/(igloo|cartridge)\\.local\\/v1\\//, /^\\/?v1\\//];
  const pending = new Map(); let n = 0;
  addEventListener("message", e => { if (e.source !== parent) return; const m = e.data; if (!m || m.cz !== 1 || !pending.has(m.id)) return; pending.get(m.id)(m); });
  const call = (path, body, onChunk, signal) => {
    const id = ++n;
    const p = new Promise((res, rej) => {
      if (signal && signal.aborted) return rej(new DOMException("Aborted", "AbortError"));
      pending.set(id, m => { if (m.type === "chunk") return onChunk && onChunk(m.data); pending.delete(id); m.type === "error" ? rej(Object.assign(new Error(m.error.message), {status:m.error.status || 500})) : res(m.data); });
      if (signal) signal.addEventListener("abort", () => { pending.delete(id); parent.postMessage({cz:1, abort:id}, "*"); rej(new DOMException("Aborted", "AbortError")); }, {once:true});
      parent.postMessage({cz:1, id, path, body}, "*");
    });
    p._czId = id;
    return p;
  };
  const json = (o, status = 200) => new Response(JSON.stringify(o), {status, headers:{"content-type":"application/json"}});
  const parseJsonLoose = s => { const t = String(s || "").trim().replace(/^\\\`\\\`\\\`(?:json)?\\s*/i, "").replace(/\\s*\\\`\\\`\\\`$/, ""); return JSON.parse(t); };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const base = BASE.find(r => r.test(url));
    if (!base) return realFetch(input, init);
    const path = url.replace(base, "").split("?")[0];
    let body = init.body; if (body == null && input instanceof Request) body = await input.text();
    try { body = body ? JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body)) : null; } catch { return json({error:{message:"Body must be JSON"}}, 400); }
    if (/^models/.test(path)) return json(await call("models"));
    if (!/^chat\\/completions/.test(path)) return json({error:{message:"This platform supports /v1/chat/completions and /v1/models."}}, 404);
    if (body && body.stream){
      const enc = new TextEncoder();
      return new Response(new ReadableStream({start(ctrl){
        call("chat", body, c => ctrl.enqueue(enc.encode("data: " + JSON.stringify(c) + "\\n\\n")), init.signal)
          .then(() => { ctrl.enqueue(enc.encode("data: [DONE]\\n\\n")); ctrl.close(); }, err => ctrl.error(err));
      }}), {headers:{"content-type":"text/event-stream"}});
    }
    try { return json(await call("chat", body, null, init.signal)); } catch (e) { return json({error:{message:e.message}}, e.status || 500); }
  };
  const api = {
    baseURL: "https://igloo.local/v1",
    async chat(messages, opts = {}){ const {signal, ...rest} = opts; const r = await fetch("/v1/chat/completions", {method:"POST", signal, body:JSON.stringify({messages, ...rest})}); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.choices[0].message.content; },
    async json(messages, schema, opts = {}){
      const {signal, ...rest} = opts;
      const rf = schema ? {type:"json_object", schema} : {type:"json_object"};
      const txt = await api.chat(messages, {temperature:0.2, ...rest, signal, response_format:rf});
      return parseJsonLoose(txt);
    },
    async classify(text, labels, opts = {}){
      const list = (Array.isArray(labels) ? labels : []).map(String).filter(Boolean);
      if (!list.length) throw new Error("classify() requires a non-empty labels array");
      const sys = (opts.system || "Classify the input into exactly one label.") + " Return JSON: {\\"label\\": \\"...\\"}. Allowed labels: " + list.join(", ");
      const schema = {type:"object", properties:{label:{type:"string", enum:list}}, required:["label"]};
      const out = await api.json([{role:"system", content:sys}, {role:"user", content:String(text || "").slice(0, 2000)}], schema, {temperature:0.1, max_tokens:40, ...opts});
      return list.includes(out?.label) ? out : {label:list[0]};
    },
    async *stream(messages, opts = {}){
      const {signal, ...rest} = opts;
      const q = []; let done = false, wake = null, err = null;
      const req = call("chat", {messages, ...rest, stream:true}, c => { q.push(c.choices?.[0]?.delta?.content || ""); wake && wake(); }, signal);
      req.then(() => { done = true; wake && wake(); }, e => { err = e; done = true; wake && wake(); });
      try {
        while (true){ if (q.length){ const t = q.shift(); if (t) yield t; continue; } if (done){ if (err) throw err; return; } await new Promise(r => wake = r); wake = null; }
      } finally { if (!done && req._czId){ pending.delete(req._czId); parent.postMessage({cz:1, abort:req._czId}, "*"); } }
    },
    info: () => call("info"),
    player: () => call("player"),
    unlockMedal: (id, info = {}) => call("medal", {id, ...info}),
    postScore: (value, board = "default") => call("score", {value, board}),
    save: (slot, data) => call("save", {slot, data}),
    load: slot => call("load", {slot}),
    speak: (text, opts = {}) => call("speak", {text, ...opts}),
    voices: () => call("voices")
  };
  const frozen = Object.freeze(api);
  for (const name of ["igloo", "cartridge"]) Object.defineProperty(window, name, {value:frozen, writable:false, configurable:false});   // "cartridge" is the older name; carts already published use it
})();`;

/* The game's policy and the shim go first in the document, in a <head> of our own, whatever the game's markup looks like.
   (Looking for the game's own <head> to put them in is how a "<header>" once got the policy placed where browsers ignore it.)
   The parser folds the game's own <html>/<head> tags into ours. */
function gameDoc(html, opts = {}){
  const raw = String(html || "");
  const csp = (opts.strict ?? !gameUsesCdn(raw)) ? GAME_CSP_STRICT : GAME_CSP_CDN;
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><script>${SHIM}<\/script>`;
  return "<!DOCTYPE html><html><head>" + head + "</head>" + raw.replace(/^\s*<!doctype[^>]*>/i, "");
}

/* ---------- storage: uploads live in this browser (IndexedDB) ---------- */
const GDB = {
  db:null, mem:[],
  open(){ return this.db ? Promise.resolve(this.db) : new Promise(res => { try { const r = indexedDB.open("cz-games", 1); r.onupgradeneeded = () => r.result.createObjectStore("games", {keyPath:"id"}); r.onsuccess = () => res(this.db = r.result); r.onerror = () => res(null); } catch { res(null); } }); },
  async tx(mode, fn){ const db = await this.open(); if (!db) return fn(null); return new Promise(res => { const t = db.transaction("games", mode), s = t.objectStore("games"); const out = fn(s); t.oncomplete = () => res(out?.result ?? out); t.onerror = () => res(null); }); },
  async all(){ const db = await this.open(); if (!db) return this.mem; return new Promise(res => { const r = db.transaction("games").objectStore("games").getAll(); r.onsuccess = () => res(r.result || []); r.onerror = () => res([]); }); },
  async put(g){ const db = await this.open(); if (!db){ this.mem = [g, ...this.mem.filter(x => x.id !== g.id)]; return; } await this.tx("readwrite", s => s.put(g)); },
  async del(id){ const db = await this.open(); if (!db){ this.mem = this.mem.filter(x => x.id !== id); return; } await this.tx("readwrite", s => s.delete(id)); }
};
let MY_GAMES = [];
const refreshGames = async () => { MY_GAMES = await GDB.all(); MY_GAMES.sort((a, b) => b.added - a.added); };
const allGames = () => [...BUNDLED_GAMES.map(g => ({...g, bundled:true})), ...COMMUNITY_GAMES, ...MY_GAMES];

/* ---------- the bridge: parent side ---------- */
const BR = {frame:null, game:null, live:0, queue:[], running:new Set(), calls:0, tokens:0, waiters:[], session:0, log:[]};
/* How many of a game's requests run at once. A model in the page takes one at a time. The desktop app's engine answers a
   few side by side, which is what lets a game ask three characters the same question without tripling the wait. */
const bridgeLanes = () => !MOCK && S.loaded === "local" && ST.on ? 3 : 1;
function bridgeTake(){ return new Promise(r => { const go = () => { BR.live++; r(); }; BR.live < bridgeLanes() ? go() : BR.queue.push(go); }); }
function bridgeGive(){ BR.live = Math.max(0, BR.live - 1); const next = BR.queue.shift(); if (next) next(); }
function stopGame(){
  BR.session++;
  if (BR.running.size){ try { S.engine?.interruptGenerate(); } catch {} BR.running.clear(); }
  BR.waiters.splice(0).forEach(r => r(false));
  if (BR.frame){ BR.frame.remove(); BR.frame = null; }
  showGameGate(false);
}
function waitRuntime(sess){
  if (S.loaded) return Promise.resolve(true);
  showGameGate(true);
  return new Promise(r => BR.waiters.push(ok => r(ok !== false && sess === BR.session)));
}
function runtimeReady(){ showGameGate(false); BR.waiters.splice(0).forEach(r => r(true)); renderTierWarn(); }
function showGameGate(on){
  const g = $("#gGate"); if (!g) return; g.hidden = !on;
  if (on){
    const k = DB.rt, isLoc = isLocalRt(k);
    $("#gGateTxt").textContent = isLoc ? (ST.on ? stationGateText() : `This game will talk to your local server (${DB.local.url}).`) : S.gpu ? `This game runs on the ${RT[k].name} runtime: ${RT[k].model}, ${gbOf(k)} GB, downloaded once and cached.` : "This browser doesn't support WebGPU. Connect a local Ollama / LM Studio server instead.";
    $("#gGateBtn").hidden = !canUseRt(k);
    $("#gGateBtn").textContent = isLoc ? (ST.on ? "Start playing" : "Connect local server") : isCached(k) ? "Start runtime" : "Install and play";
  }
}
/* What is answering right now: its tier, and for a model in the desktop app the context window it was started with. */
const liveStationModel = () => S.loaded === "local" && ST.on ? ST.models.find(m => m.key === ST.status?.running?.key) || null : null;
const liveTier = () => !S.loaded ? null : S.loaded !== "local" ? S.loaded : liveStationModel()?.tier || "tower";
const liveBudget = () => gameBudget(liveStationModel()?.ctx || 0);
const tierRank = t => GAME_RUNTIMES.indexOf(t);
function cleanChat(b, B = liveBudget()){
  if (!b || !Array.isArray(b.messages) || !b.messages.length) throw {status:400, message:"messages must be a non-empty array"};
  const text = c => typeof c === "string" ? c : Array.isArray(c) ? c.map(p => typeof p === "string" ? p : p?.text || "").join("\n") : String(c ?? "");
  let msgs = b.messages.slice(-B.msgs).map(m => ({role:["system","user","assistant","developer"].includes(m?.role) ? (m.role === "developer" ? "system" : m.role) : "user", content:text(m?.content).slice(0, B.chars)})).filter(m => m.content);
  const sys = msgs.filter(m => m.role === "system").map(m => m.content).join("\n\n").slice(0, B.sys); msgs = msgs.filter(m => m.role !== "system");
  while (msgs.reduce((a, m) => a + m.content.length, 0) + sys.length > B.chars && msgs.length > 1) msgs.shift();
  if (!msgs.length || msgs.at(-1).role !== "user") throw {status:400, message:"The last message must be from the user."};
  if (msgs.length === 1 && msgs[0].content.length + sys.length > B.chars) msgs[0].content = msgs[0].content.slice(-Math.max(2000, B.chars - sys.length));
  if (sys) msgs.unshift({role:"system", content:sys});
  const n = (v, a, z, d) => Number.isFinite(+v) ? clamp(+v, a, z) : d;
  const req = {messages:msgs, temperature:n(b.temperature, 0, 2, 0.7), top_p:n(b.top_p, 0.01, 1, 1), max_tokens:Math.round(n(b.max_tokens ?? b.max_completion_tokens, 1, B.out, 512)),
    presence_penalty:n(b.presence_penalty, -2, 2, 0), frequency_penalty:n(b.frequency_penalty, -2, 2, 0)};
  if (b.stop) req.stop = (Array.isArray(b.stop) ? b.stop : [b.stop]).slice(0, 4).map(String);
  if (b.seed != null && Number.isFinite(+b.seed)) req.seed = +b.seed;
  // how hard a reasoning model should think about this one request; only the desktop app's engine knows the word
  if (S.loaded === "local" && ST.on && ["none", "minimal", "low", "medium", "high"].includes(b.reasoning_effort)) req.reasoning_effort = b.reasoning_effort;
  const rf = b.response_format;
  if (rf && (rf.type === "json_object" || rf.type === "json_schema")){ const schema = rf.schema || rf.json_schema?.schema; req.response_format = {type:"json_object", ...(schema ? {schema:typeof schema === "string" ? schema : JSON.stringify(schema)} : {})}; }
  if (b.stream){ req.stream = true; req.stream_options = {include_usage:true}; }
  return req;
}
function mockCompletion(req){
  const fake = sc => {
    const o = {};
    for (const [k, v] of Object.entries(sc?.properties || {})){
      if (Array.isArray(v.enum) && v.enum.length) o[k] = v.enum[0];
      else o[k] = v.type === "integer" || v.type === "number" ? 7 : v.type === "boolean" ? true : v.type === "array" ? [] : v.type === "object" ? fake(v) : "demo";
    }
    return o;
  };
  if (req.response_format){ let sc = null; try { sc = req.response_format.schema ? JSON.parse(req.response_format.schema) : null; } catch {} return JSON.stringify(sc ? fake(sc) : {demo:true, note:"Scripted reply: no model in this preview."}); }
  return pick(["The machine whirs. A scripted fortune rolls out: no model is running in this preview.", "Demo mode: in the playable version, the model on your own GPU writes this reply.", "Somewhere a small model would be thinking very hard right now."]);
}
function logBridge(entry){
  BR.log.unshift(entry);
  if (BR.log.length > 30) BR.log.length = 30;
  renderInspector();
}
function renderInspector(){
  const el = $("#gInspList"), cnt = $("#gInspCount");
  if (!el) return;
  if (cnt) cnt.textContent = BR.log.length ? `(${BR.log.length})` : "";
  el.innerHTML = BR.log.length ? BR.log.map(x => `<details class="inspitem ${x.err ? "err" : ""}">
    <summary><span><b>${esc(x.path)}</b>${x.stream ? " · stream" : ""}${x.json ? " · json" : ""}</span><span class="small">${x.ms} ms · ${x.tokens || 0} tok · ${x.err ? "error" : "ok"}</span></summary>
    <div class="inspbody">
      ${x.req ? `<div><b>Request</b><pre>${esc(JSON.stringify(x.req, null, 2).slice(0, 2000))}</pre></div>` : ""}
      <div><b>${x.err ? "Error" : "Response"}</b><pre>${esc(String(x.err || x.res || "").slice(0, 2000))}</pre></div>
    </div>
  </details>`).join("") : `<p class="small">No model calls yet. Interact with the game to inspect prompts, responses, latency and errors.</p>`;
}
async function bridgeHandle(m, reply, sess){
  if (m.path === "models") return reply("done", {object:"list", data:ORDER.map(k => ({id:k, object:"model", owned_by:"igloo", model:RT[k].model, ready:isRunning(k)}))});
  if (m.path === "info") return reply("done", {runtime:S.loaded, model:liveModel()?.name || null, provider:MOCK ? "demo" : S.loaded === "local" ? "local" : "webllm", voice:typeof voiceMode === "function" ? voiceMode() : "off", demo:MOCK, tier:MOCK ? null : liveTier(), context:liveStationModel()?.ctx || 0, budget:(B => ({chars:B.chars, maxTokens:B.out}))(liveBudget()), recommended:BR.game?.runtime || "pocket", cached:Object.fromEntries(TIER_ORDER.map(k => [k, isCached(k)]))});
  if (["player", "medal", "score", "save", "load"].includes(m.path)) return reply("done", gameApi(m.path, m.body || {}));
  if (m.path === "voices") return reply("done", {engine:voiceMode(), voices:VOICE_IDS});
  if (m.path === "speak"){ const b = m.body || {}; return reply("done", {spoken:await sayLine(String(b.text ?? ""), {character:BR.game?.title, speech:{voice:String(b.voice || ""), speed:clamp(+b.speed || 1, 0.7, 1.3)}})}); }
  if (m.path !== "chat") return reply("error", {status:404, message:"Unknown endpoint"});
  let req; try { req = cleanChat(m.body); } catch (e) { logBridge({path:"chat", ms:0, err:e.message, req:m.body}); return reply("error", e); }
  bridgeTake().then(async () => {
    if (sess !== BR.session) return;
    BR.running.add(m.id); BR.calls++;
    const t0 = performance.now(); let outTxt = "", outTok = 0;
    try {
      if (!MOCK){ const ok = await waitRuntime(sess); if (!ok || sess !== BR.session) return; }
      const created = Math.floor(Date.now() / 1000), model = S.loaded || "demo";
      if (MOCK){
        const t = mockCompletion(req); outTxt = t;
        if (req.stream){ for (const w of t.split(/(?<=\s)/)){ if (sess !== BR.session) return; await sleep(25); reply("chunk", {id:"cz-" + m.id, object:"chat.completion.chunk", created, model, choices:[{index:0, delta:{content:w}, finish_reason:null}]}); } logBridge({path:"chat", stream:true, json:!!req.response_format, ms:Math.round(performance.now() - t0), tokens:0, req:req.messages, res:outTxt}); return reply("done", {}); }
        logBridge({path:"chat", json:!!req.response_format, ms:Math.round(performance.now() - t0), tokens:0, req:req.messages, res:outTxt});
        return reply("done", {id:"cz-" + m.id, object:"chat.completion", created, model, choices:[{index:0, message:{role:"assistant", content:t}, finish_reason:"stop"}], usage:{prompt_tokens:0, completion_tokens:0, total_tokens:0}});
      }
      Object.assign(req, genExtra(liveModel()));
      if (req.stream){
        const stream = await S.engine.chat.completions.create(req), tf = thinkFilter();
        for await (const ch of stream){
          if (sess !== BR.session){ try { S.engine?.interruptGenerate(); } catch {} return; }
          const c0 = ch.choices?.[0];
          if (c0?.delta && typeof c0.delta.content === "string"){ const t = tf.push(c0.delta.content) + (c0.finish_reason ? tf.end() : ""); if (!t && !c0.finish_reason && !ch.usage) continue; c0.delta = {...c0.delta, content:t}; outTxt += t; }
          reply("chunk", {...ch, model});
          if (ch.usage){ outTok = ch.usage.completion_tokens || outTok; addTokens(ch.usage.completion_tokens || 0, ch.usage.extra?.decode_tokens_per_s); BR.tokens += ch.usage.completion_tokens || 0; }
        }
        logBridge({path:"chat", stream:true, json:!!req.response_format, ms:Math.round(performance.now() - t0), tokens:outTok, req:req.messages, res:outTxt});
        return reply("done", {});
      }
      const r = await S.engine.chat.completions.create(req);
      if (sess !== BR.session) return;
      if (r.choices?.[0]?.message && typeof r.choices[0].message.content === "string") r.choices[0].message.content = stripThink(r.choices[0].message.content);
      outTok = r.usage?.completion_tokens || 0; outTxt = r.choices?.[0]?.message?.content || "";
      addTokens(outTok, r.usage?.extra?.decode_tokens_per_s); BR.tokens += outTok;
      logBridge({path:"chat", json:!!req.response_format, ms:Math.round(performance.now() - t0), tokens:outTok, req:req.messages, res:outTxt});
      reply("done", {...r, model});
    } catch (e) {
      if (sess !== BR.session) return;
      console.error(e);
      logBridge({path:"chat", stream:!!req.stream, json:!!req.response_format, ms:Math.round(performance.now() - t0), tokens:outTok, req:req.messages, err:String(e?.message || e)});
      reply("error", {status:500, message:String(e?.message || e)});
    }
    finally { BR.running.delete(m.id); renderGameStats(); }
  }).finally(bridgeGive);
}
/* The Newgrounds.io-style API: player, medals, scoreboards and save slots, kept per game in this browser. */
function gameData(id){ return DB.gameData[id] = DB.gameData[id] || {medals:{}, scores:{}, saves:{}}; }
function gameApi(path, b){
  const g = BR.game; if (!g) return null;
  const gd = gameData(g.id), str = (v, n) => String(v ?? "").slice(0, n);
  if (path === "player"){ const p = PR(); return {name:p.name || "Player", level:levelOf(p.xp), title:titleOf(levelOf(p.xp)), avatar:avatarSVG(p.avatar, 64)}; }
  if (path === "medal"){
    const id = str(b.id, 24).toLowerCase().replace(/[^a-z0-9-]/g, ""); if (!id) return {error:"A medal needs an id"};
    if (!gd.medals[id] && Object.keys(gd.medals).length >= 30) return {error:"This game has reached its 30-medal limit"};
    const meta = {name:str(b.name || id, 40), desc:str(b.desc, 120), points:[5, 10, 25, 50, 100].includes(+b.points) ? +b.points : 10};
    gd.medals[id] = meta; const fresh = award(g.id, {id, ...meta}); if (fresh) addCoins(meta.points); save(); return {id, unlocked:fresh};
  }
  if (path === "score"){
    const v = Number(b.value); if (!Number.isFinite(v)) return {error:"Score must be a number"};
    const board = str(b.board || "default", 24), prev = gd.scores[board], isBest = prev == null || v > prev;
    if (isBest) gd.scores[board] = v; if (board === "default") PR().best[g.id] = Math.max(PR().best[g.id] ?? -Infinity, v); save();
    return {board, best:Math.max(v, prev ?? v), isBest};
  }
  if (path === "save"){
    const slot = str(b.slot || "default", 24), json = JSON.stringify(b.data ?? null);
    if (json.length > 100000) return {error:"Save data is limited to 100 KB per slot"};
    if (!(slot in gd.saves) && Object.keys(gd.saves).length >= 10) return {error:"Games get up to 10 save slots"};
    gd.saves[slot] = JSON.parse(json); save(); return {slot, saved:true};
  }
  if (path === "load") return gd.saves[str(b.slot || "default", 24)] ?? null;
}
addEventListener("message", e => {
  if (!BR.frame || e.source !== BR.frame.contentWindow) return;
  const m = e.data; if (!m || m.cz !== 1) return;
  if (m.abort){ if (BR.running.has(m.abort)) try { S.engine?.interruptGenerate(); } catch {} return; }
  const win = e.source, sess = BR.session;
  bridgeHandle(m, (type, data) => { if (sess !== BR.session || !BR.frame) return; try { win.postMessage(type === "error" ? {cz:1, id:m.id, type, error:{status:data.status || 500, message:data.message || String(data)}} : {cz:1, id:m.id, type, data}, "*"); } catch {} }, sess);
});
/* A game built for a bigger model than the one running says so, once, and offers the way to get there. */
function renderTierWarn(){
  const el = $("#gTierWarn"), g = BR.game; if (!el) return;
  const want = g?.runtime, have = liveTier();
  if (!g || MOCK || g._keepTier || !want || tierRank(want) < 0 || (have && tierRank(have) >= tierRank(want)) || (!have && want !== "studio")){ el.hidden = true; return; }
  const studio = want === "studio", name = studio ? "Studio" : TIERS[want].name;
  const haveName = have ? (S.loaded === "local" ? LOCAL_MODEL.name : RT[have].model) : "";
  const inst = studio && ST.on ? ST.models.find(m => m.tier === "studio" && m.installed) : null;
  el.hidden = false;
  el.innerHTML = `<span>Built for a <b>${esc(name)}</b> model${studio ? ", which runs in the desktop app" : ""}. ${have ? `${esc(haveName)} is running: expect it to lose the thread.` : "Nothing that size is running here yet."}</span>`
    + (studio ? (inst && ST.level === "admin" ? `<button type="button" class="go sm" data-gtier="run:${esc(inst.key)}">Switch to ${esc(inst.name)}</button>` : `<a href="#console">${ST.on ? "Get a Studio model" : "Get the desktop app"}</a>`) : `<button type="button" class="go sm" data-gtier="rt:${want}">Switch to ${esc(name)}</button>`)
    + (have ? `<button type="button" class="ghost sm" data-gtier="keep">Play anyway</button>` : "");
}
function renderGameStats(){ const el = $("#gStats"); if (el) el.textContent = `${BR.calls} model ${BR.calls === 1 ? "call" : "calls"} · ${BR.tokens.toLocaleString()} tokens on this device`; }

/* ---------- playing an uploaded game ---------- */
async function playGame(g){
  stopGame();
  if (!g.html && g.path){ try { const r = await fetch(g.path); if (!r.ok) throw 0; g.html = (await r.text()).slice(0, MAX_GAME * 2); } catch { toast("Couldn't load that game."); location.hash = "#portal"; return; } }
  const usesCdn = gameUsesCdn(g.html);
  BR.game = g; BR.calls = 0; BR.tokens = 0; BR.log = [];
  $("#gActs").innerHTML = (g.shared ? `<button type="button" class="ok sm" data-savegame>Save to your games</button>` : "") + `<button type="button" class="ghost sm" data-sharegame>Copy play link</button>`;
  $("#gTitle").textContent = g.title; $("#gKick").textContent = `Uploaded game${g.author ? " · by " + g.author : ""}`;
  $("#gInfo").textContent = g.blurb || "";
  if (g.community && g.issue) $("#gKick").innerHTML = `Community game · by ${esc(g.author)} · <a href="${REPO_URL}/issues/${+g.issue || 0}" target="_blank" rel="noopener">submission</a>`;
  const badge = $("#gNetBadge");
  if (badge) badge.innerHTML = usesCdn ? `<span class="dot" style="background:var(--acc2)"></span>Sandboxed · CDN scripts` : `<span class="dot y"></span>Strict offline · no network`;
  const holder = $("#gFrameWrap"); holder.querySelector("iframe")?.remove();
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-pointer-lock"); f.setAttribute("title", g.title); f.setAttribute("referrerpolicy", "no-referrer");
  f.srcdoc = gameDoc(g.html, {strict:!usesCdn}); holder.prepend(f); BR.frame = f;
  renderGameStats(); renderInspector(); showGameGate(false); renderTierWarn();
}

/* ---------- upload page ---------- */
let DRAFT = null;
function setDraft(html, name){
  if (new Blob([html]).size > MAX_GAME) return toast("That file is over 5 MB. Inline smaller assets or compress them.");
  const t = (html.match(/<title[^>]*>([^<]{1,80})<\/title>/i) || [])[1];
  DRAFT = {html}; $("#uHtml").value = html.length > 200000 ? "" : html; $("#uHtml").placeholder = html.length > 200000 ? `${name || "File"} loaded (${kb(new Blob([html]).size)}). Too large to show here.` : $("#uHtml").placeholder;
  if (t && !$("#uTitle").value) $("#uTitle").value = t.trim();
  const usesApi = /v1\/chat\/completions|(?:igloo|cartridge)\.(chat|stream|json|classify)/.test(html);
  const cdn = gameUsesCdn(html);
  $("#uStatus").textContent = `${name ? name + ": " : ""}${kb(new Blob([html]).size)} · ${usesApi ? "uses the model API" : "doesn't call the model API yet"} · ${cdn ? "loads CDN scripts" : "strict offline"}`;
}
function draftGame(){
  const html = DRAFT?.html || $("#uHtml").value; if (!html.trim()) { toast("Add an HTML file or paste some HTML first"); return null; }
  const title = $("#uTitle").value.trim() || "Untitled game";
  const tags = ($("#uTags")?.value || "").split(",").map(t => t.trim().toLowerCase().replace(/[^a-z0-9-]/g, "")).filter(Boolean).slice(0, 5);
  const colors = [$("#uCol0")?.value || "#1a1d2b", $("#uCol1")?.value || "#7c5cff", $("#uCol2")?.value || "#b6f23a"];
  const motif = MOTIFS.includes($("#uMotif")?.value) ? $("#uMotif").value : "disk";
  const runtime = GAME_RUNTIMES.includes($("#uRuntime")?.value) ? $("#uRuntime").value : "pocket";
  return {id:$("#uForm").dataset.id || "g-" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30) + "-" + Date.now().toString(36), title:title.slice(0, 60), author:$("#uAuthor").value.trim().slice(0, 40), blurb:$("#uBlurb").value.trim().slice(0, 160), html, genre:$("#uGenre").value, tags, runtime, colors, motif, added:Date.now()};
}
$("#uFile").onchange = async e => { const f = e.target.files[0]; if (f) setDraft(await f.text(), f.name); e.target.value = ""; };
$("#uDrop").addEventListener("dragover", e => { e.preventDefault(); $("#uDrop").classList.add("over"); });
$("#uDrop").addEventListener("dragleave", () => $("#uDrop").classList.remove("over"));
$("#uDrop").addEventListener("drop", async e => { e.preventDefault(); $("#uDrop").classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) setDraft(await f.text(), f.name); });
$("#uHtml").addEventListener("input", () => { DRAFT = null; if ($("#uHtml").value.trim()) setDraft($("#uHtml").value); });
$("#uTest").onclick = () => { const g = draftGame(); if (!g) return; BR.pendingTest = g; location.hash = "#game-test"; };
$("#uSave").onclick = async () => { const g = draftGame(); if (!g) return; await GDB.put(g); $("#uForm").dataset.id = g.id; await refreshGames(); toast(`"${g.title}" saved to your games`); };
$("#uStarter").onclick = async () => { const t = BUNDLED_GAMES.find(g => g.id === "starter")?.html || ""; try { await navigator.clipboard.writeText(t); toast("Starter template copied"); } catch { setDraft(t, "starter.html"); toast("Starter template loaded into the box"); } };
$("#uLoadExample").onclick = () => { const z = BUNDLED_GAMES.find(g => g.id === "zoltar"); setDraft(z.html, "zoltar.html"); toast("Example loaded. Press Play test."); };
$("#gGateBtn").onclick = () => loadRuntime(DB.rt);
$("#gActs").onclick = async e => {
  const g = BR.game; if (!g) return;
  if (e.target.dataset.sharegame != null) shareGameLink(g);
  if (e.target.dataset.savegame != null){ const copy = {...g, id:"g-" + hashId(g.html) + "-" + Date.now().toString(36), shared:false}; await GDB.put(copy); await refreshGames(); e.target.remove(); toast("Saved to Your games"); }
};
$("#uSubmit").onclick = () => { const g = draftGame(); if (g) submitGame(g); };
$("#uShare").onclick = () => { const g = draftGame(); if (g) shareGameLink(g); };
$("#gInspClear")?.addEventListener("click", () => { BR.log = []; renderInspector(); });
$("#gTierWarn")?.addEventListener("click", async e => {
  const a = e.target.dataset?.gtier; if (!a) return;
  if (a === "keep"){ if (BR.game) BR.game._keepTier = true; }
  else if (a.startsWith("rt:")) await loadRuntime(a.slice(3));
  else if (a.startsWith("run:")){ try { ST.status = await stFetch("/igloo/run", {body:{key:a.slice(4)}}); DB.rt = "local"; save(); await loadRuntime("local"); await stationRefresh(); } catch (err) { toast(String(err?.message || err)); } }
  renderTierWarn();
});
