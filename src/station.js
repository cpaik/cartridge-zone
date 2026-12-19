/* ---------- the desktop app (desktop/station.mjs) ----------
   When this page is served by the app, or has been paired with it, the "local" runtime is the app: models are downloaded,
   stored and run on that computer, outside the browser. A phone on the same Wi-Fi loads this same page from the computer,
   pairs by scanning a code, and plays through the computer's model. */
const STATION_DEFAULT = "http://127.0.0.1:7717";
const APP_RELEASES = "https://github.com/cpaik/cartridge-zone/releases/latest";
const SHELL = /Electron\//.test(navigator.userAgent);
const IGLOO_MARK = `<svg viewBox="0 0 1024 1024" width="72" height="72" aria-hidden="true"><defs><linearGradient id="igbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#232634"/><stop offset="1" stop-color="#0b0c10"/></linearGradient><linearGradient id="igc" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a590ff"/><stop offset="1" stop-color="#6a45f5"/></linearGradient></defs><rect x="60" y="60" width="904" height="904" rx="204" fill="url(#igbg)"/><g transform="translate(0 -46)"><clipPath id="igd"><path d="M192 700a320 320 0 0 1 640 0z"/></clipPath><path d="M192 700a320 320 0 0 1 640 0z" fill="url(#igc)"/><g clip-path="url(#igd)" stroke="#0b0c1066" stroke-width="14" stroke-linecap="round" fill="none"><path d="M180 594h664M180 488h664"/><path d="M300 594v106M724 594v106M256 488v106M406 488v106M618 488v106M768 488v106M512 380v108M388 400v88M636 400v88"/></g><path d="M388 700v-90a124 124 0 0 1 248 0v90z" fill="#ddd5ff"/><path d="M424 700v-88a88 88 0 0 1 176 0v88z" fill="#0b0c10"/><path d="M488 596l62 40-62 40z" fill="#c4ff3e"/><rect x="150" y="696" width="724" height="40" rx="20" fill="#ddd5ff"/></g></svg>`;
const stSame = () => ST.on && ST.base === location.origin;   // this page was served by the app itself
const fmtGb = b => (b / 1e9).toFixed(b >= 1e10 ? 0 : 1) + " GB";
const fmtRate = r => r >= 1e6 ? (r / 1e6).toFixed(1) + " MB/s" : Math.max(1, Math.round(r / 1e3)) + " KB/s";
const fmtLeft = s => s < 60 ? "under a minute left" : s < 3600 ? `${Math.round(s / 60)} min left` : `${(s / 3600).toFixed(1)} h left`;
const stPct = d => d.total ? Math.min(100, Math.round(d.done / d.total * 100)) : 0;
const dlText = d => d.total ? `${fmtGb(d.done)} of ${fmtGb(d.total)}${d.rate ? ` · ${fmtRate(d.rate)} · ${fmtLeft((d.total - d.done) / d.rate)}` : ""}` : "Looking it up…";
const dlBar = d => `<div class="dl"><div class="dlb"><i style="width:${stPct(d)}%"></i></div><span>${dlText(d)}</span></div>`;
const tierPill = t => `<span class="tier t-${esc(t)}">${esc(ST.tiers[t]?.name || t)}</span>`;

/* The desktop app writes a key into the page when the player opens it on the computer itself (never when another site or a
   script opened it). Sending it back is what makes this page the app's own page; it is taken out of the document at once. */
const ADMIN_KEY = (() => { const m = document.querySelector('meta[name="igloo-admin"]'), k = m?.content || ""; m?.remove(); return k; })();
const stAuth = () => ({...(DB.station.token ? {Authorization:"Bearer " + DB.station.token} : {}), ...(ADMIN_KEY && ST.base === location.origin ? {"X-Igloo-Admin":ADMIN_KEY} : {})});
async function stFetch(path, o = {}){
  let r;
  try { r = await fetch(ST.base + path, {method:o.method || (o.body ? "POST" : "GET"), headers:{...(o.body ? {"Content-Type":"application/json"} : {}), ...stAuth()}, body:o.body ? JSON.stringify(o.body) : undefined, signal:o.signal}); }
  catch (e) { throw Object.assign(new Error(`Can't reach ${ST.name || "the desktop app"}. Is Igloo still open on that computer?`), {code:"offline"}); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok){ if (r.status === 401){ ST.level = "none"; } throw Object.assign(new Error(j.error?.message || `The desktop app answered ${r.status}.`), {status:r.status, code:j.error?.code}); }
  return j;
}
async function stationHello(base){
  const r = await fetch(base + "/igloo/hello", {headers:{...(DB.station.token ? {Authorization:"Bearer " + DB.station.token} : {}), ...(ADMIN_KEY && base === location.origin ? {"X-Igloo-Admin":ADMIN_KEY} : {})}, signal:AbortSignal.timeout(2500)});
  const h = await r.json(); if (h.app !== "igloo-station") throw new Error("not a station");
  ST.on = true; ST.base = base; ST.level = h.level; ST.name = h.name || "your computer";
  if (!DB.station.seen || DB.station.base !== base){ DB.station.seen = 1; DB.station.base = base; DB.rt = "local"; save(); }
  return h;
}
/* Inside the app the page wears the app's look: a title bar it draws itself, client-style tabs, a status bar. */
function stationSkin(){
  const on = stSame(); document.body.classList.toggle("app", on);
  if (on && SHELL) document.body.classList.add("shell", /Mac/i.test(navigator.userAgent) ? "mac" : /Windows/i.test(navigator.userAgent) ? "win" : "linux");
  document.querySelectorAll("#nav a[data-app]").forEach(a => { a.dataset.web = a.dataset.web || a.textContent; a.textContent = on ? a.dataset.app : a.dataset.web; });
  $("#consoleH").textContent = on ? "Models" : "Your console"; $("#consoleLede").hidden = on;
  const p1 = $("#pitch1"); p1.dataset.web = p1.dataset.web || p1.innerHTML;
  p1.innerHTML = on ? `<b>Set up once</b>The app picks the right model for your computer and keeps it on disk. Change it any time on the <a href="#console">Models</a> page.` : p1.dataset.web;
}
/* Called once at start. Only looks where the app can actually be: the origin that served this page over plain http, or an
   address this browser was paired with before. The hosted site never probes a visitor's machine uninvited. */
async function stationBoot(){
  const same = location.protocol === "http:" ? location.origin : "";
  const key = /^#pair=([\w-]{8,64})$/.exec(location.hash)?.[1];   // arrived by scanning the code on the computer's screen
  if (key) history.replaceState(null, "", location.pathname + "#portal");
  for (const base of [...new Set([same, DB.station.base].filter(Boolean))]){
    try { await stationHello(base); break; } catch {}
  }
  stationSkin();
  if (!ST.on) return false;
  if (ST.level === "none"){
    let paired = false;
    if (key) try { await stationPaired(await stFetch("/igloo/pair", {body:{key, name:stationDeviceName()}})); paired = true; } catch (e) { toast(e.message); }
    if (!paired){ stationBar(); openPairDlg(); }
    return true;
  }
  stationRefresh().then(async () => {
    stationPullCarts();
    if (ST.level === "admin"){
      try { ST.info = await stFetch("/igloo/setup"); } catch {}
      if (!ST.status?.setup?.done && !ST.models.some(m => m.installed)) return openSetup();
      if (["engine", "starter", "model", "switch"].includes(ST.status?.setup?.phase)) return openSetup();   // the window was closed mid-setup
    }
    if (DB.rt === "local" && ST.status?.running && !S.loaded) loadRuntime("local");
  });
  return true;
}
async function stationRefresh(){
  if (!ST.on || ST.level === "none") return;
  clearTimeout(ST.poll);
  try {
    const j = await stFetch("/igloo/models"); ST.models = j.models; ST.tiers = j.tiers; ST.order = j.order; ST.status = j.status; ST.name = j.status.name; ST.note = "";
    if (ST.level === "admin"){
      const before = ST.devices.length; ST.devices = (await stFetch("/igloo/devices")).devices; ST.app = await stFetch("/igloo/app");
      if (ST.pair && ST.devices.length > before){ ST.pair = null; toast(`${ST.devices.at(-1).name} is paired`); }   // the phone finished: put the codes away
    }
    ST.library = (await stFetch("/igloo/library")).items;
    if (S.loaded === "local" && !ST.status.running && !ST.status.starting && !ST.status.idled){ S.loaded = null; S.loadedModel = null; S.engine = null; }   // stopped on the computer (asleep is fine: it wakes on the next line)
    else if (S.loaded === "local" && ST.status.running) S.localModel = ST.status.running.name;
  } catch (e) { ST.note = e.message; if (e.code === "pair") openPairDlg(); }
  const sig = JSON.stringify([ST.status?.running?.key, ST.status?.starting, ST.models.map(m => m.installed), ST.note, S.loaded]);
  if (sig !== ST.sig){ ST.sig = sig; renderRt(); if (G) renderGate(); }
  stationBar();
  if (!$("#setupDlg").hidden) renderSetup();
  // Redraw the Models page as downloads move, but never under a finger or a half-typed field.
  if ($("#v-console").classList.contains("on") && !ST.down && !document.activeElement?.matches?.("#consoleBody input, #consoleBody select, #consoleBody textarea")) renderConsole();
  const s = ST.status, busy = s && (s.starting || s.engine || s.tunnel?.fetch || s.tunnel?.away?.state === "trying" || (ST.pair && ST.pair.expires > Date.now()) || Object.values(s.downloads || {}).some(d => !d.error) || ["engine", "starter", "model", "switch"].includes(s.setup?.phase) || ["checking", "downloading"].includes(ST.app?.update?.state));
  ST.poll = setTimeout(stationRefresh, busy ? 900 : 15000);
}
/* The strip along the bottom of the app: what's running, what's downloading, whether a phone can join. */
function stationBar(){
  if (!stSame()) return;
  const s = ST.status || {}, run = s.running, dls = Object.entries(s.downloads || {}).filter(([, d]) => !d.error), have = ST.models.some(m => m.installed);
  $("#gpuDot").className = "dot" + (run ? " y" : "");
  if (!S.loading && / is running on /.test($("#ptxt").textContent)) $("#ptxt").textContent = "";   // the chip beside it already says so
  $("#gpuTxt").textContent = ST.level === "none" ? "Not paired yet" : run ? `${run.name} · ready` : s.starting ? "Starting the model…" : have ? "Model asleep · wakes when you play" : "No model yet";
  const pills = [];
  if (dls.length){ const [k, d] = dls[0], m = ST.models.find(x => x.key === k); pills.push(`<a class="pill hot" href="#console">↓ <b>${esc(m?.name || "Model")}</b>${d.total ? ` ${stPct(d)}%` : ""}${d.rate ? ` · ${fmtRate(d.rate)}` : ""}</a>`); }
  if (ST.level === "admin") pills.push(`<a class="pill opt" href="#console">Phone play <b>${s.phone ? (s.devices ? `${s.devices} paired` : "on") : "off"}</b></a>`);
  else pills.push(`<span class="pill opt">Playing through <b>${esc(ST.name)}</b></span>`);
  if (ST.app?.update?.state === "ready") pills.push(`<a class="pill hot" href="#" data-st="app:install">Update ready · <b>Restart</b></a>`);
  $("#stBar").innerHTML = pills.join("");
}
const stationGateText = () => { const r = ST.status?.running; return r ? `${r.name} is running on ${ST.name}. Nothing to download here.` : ST.models.some(m => m.installed) ? `Plays on ${ST.name}, outside this browser. Starting takes a few seconds.` : ST.level === "admin" ? "No model is installed on this computer yet. Setting up takes one press." : `No model is installed on ${ST.name} yet. Finish setting up there first.`; };
/* Make sure a model is running on the computer, starting the last one used if needed. Returns its name. */
async function stationReady(){
  if (ST.level === "none") throw Object.assign(new Error("Pair this device with your computer first."), {code:"pair"});
  progress(0.2, `Asking ${ST.name}…`); await stationRefresh();
  if (ST.note) throw new Error(ST.note);
  if (!ST.status.running){
    const have = ST.models.filter(m => m.installed), pick = have.find(m => m.key === ST.status.last) || have[0];
    if (!pick) throw new Error(ST.level === "admin" ? "No model is installed on this computer yet." : `No model is installed on ${ST.name} yet. Finish setting up there first.`);
    progress(0.5, `Starting ${pick.name} on ${ST.name}. Large models take a minute to load…`);
    ST.status = await stFetch("/igloo/run", {body:{key:pick.key}});
  }
  return ST.status.running.name;
}

/* ---------- pairing ---------- */
const stationDeviceName = () => (PR().name ? PR().name + "'s " : "") + (/iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : /Android/.test(navigator.userAgent) ? "phone" : "browser");
async function stationPaired(j){
  DB.station = {base:ST.base, token:j.token, name:j.station, seen:1}; DB.rt = "local"; save();
  ST.on = true; ST.level = "play"; ST.name = j.station; $("#pairDlg").hidden = true; $("#pairCode").value = "";
  toast(`Paired with ${j.station}`); await stationRefresh(); stationPullCarts(); if ($("#v-console").classList.contains("on")) renderConsole();
  if (ST.status?.running || ST.models.some(m => m.installed)) loadRuntime("local");
}
function openPairDlg(base){
  if (base) ST.base = base;
  $("#pairP").innerHTML = `On your computer, open Igloo, go to <b>Models</b> and press <b>Add a phone</b>. Scan the code it shows with this device's camera, or type the six digits here.`;
  $("#pairName").value = $("#pairName").value || stationDeviceName();
  $("#pairStatus").textContent = ""; $("#pairDlg").hidden = false; setTimeout(() => $("#pairCode").focus(), 50);
}
$("#pairClose").onclick = () => { $("#pairDlg").hidden = true; };
$("#pairForm").onsubmit = async e => {
  e.preventDefault(); $("#pairGo").disabled = true; $("#pairStatus").textContent = "Checking…";
  try { await stationPaired(await stFetch("/igloo/pair", {body:{code:$("#pairCode").value, name:$("#pairName").value}})); }
  catch (err) { $("#pairStatus").textContent = err.message; }
  $("#pairGo").disabled = false;
};
/* From the hosted site: the player says the app is running here, so look for it. The browser may ask permission to reach this computer. */
async function stationConnect(){
  try { ST.base = STATION_DEFAULT; const h = await stationHello(STATION_DEFAULT); if (h.level === "none") openPairDlg(); else { await stationRefresh(); loadRuntime("local"); } }
  catch (e) { ST.on = false; toast("No desktop app answered on this computer. Start Igloo and try again."); }
  renderConsole();
}
function stationForget(){ clearTimeout(ST.poll); DB.station = {base:"", token:"", name:"", seen:0}; if (DB.rt === "local") DB.rt = "pocket"; save(); if (S.loaded === "local"){ S.loaded = null; S.loadedModel = null; S.engine = null; } ST.on = false; ST.level = "none"; stationSkin(); renderRt(); renderConsole(); toast("Disconnected from the desktop app"); }

/* ---------- carts kept on the computer: made on the desktop, there on the phone ---------- */
async function stationPullCarts(){
  if (!ST.on || ST.level === "none") return 0;
  let n = 0;
  for (const it of ST.library.filter(x => x.kind === "cart" && !DB.carts.some(c => c.id === x.id))){
    try { const o = await stFetch("/igloo/library/" + encodeURIComponent(it.id)); DB.carts.push(sanitizeV3(o.cart)); n++; } catch (e) { console.warn("Skipped a library cart", e); }
  }
  if (n){ save(); loadUserCarts(); if (/^#?(mine|portal|$)/.test(location.hash.slice(1) || "portal")) route(); }
  return n;
}
async function stationSyncCarts(){
  let up = 0;
  if (ST.level === "admin") for (const c of DB.carts) if (!ST.library.some(x => x.id === c.id)){ try { await stFetch("/igloo/library", {body:{id:c.id, kind:"cart", title:c.title, cart:c}}); up++; } catch (e) { console.warn(e); } }
  await stationRefresh(); const down = await stationPullCarts();
  toast(up || down ? `${up ? up + " saved to this computer" : ""}${up && down ? ", " : ""}${down ? down + " added here" : ""}` : "Carts are already in step"); renderConsole();
}

/* ---------- first run: one screen, one press ---------- */
const SU = {info:null, model:"", lan:true, autostart:true, updates:true, change:false, pair:null, err:""};
async function openSetup(){
  $("#setupDlg").hidden = false; SU.err = ""; renderSetup();
  try { ST.info = SU.info = await stFetch("/igloo/setup"); SU.autostart = !!SU.info.app.canAutostart; } catch (e) { SU.err = e.message; }
  renderSetup(); stationRefresh();
}
function closeSetup(play){
  $("#setupDlg").hidden = true;
  if (play){ DB.rt = "local"; save(); if (!/^#?(portal)?$/.test(location.hash)) location.hash = "#portal"; loadRuntime("local"); }
}
function setupPhone(){
  if (!(ST.status || {}).phone) return "";
  return `<div class="phonec" style="padding:14px 16px"><div style="flex:1 1 240px"><b>Play on your phone</b><p class="small" style="margin:4px 0 0">Your phone connects through an encrypted WireGuard tunnel, at home or away. Adding it takes two scans.</p></div><button type="button" class="ghost sm" data-st="su:phone">Add a phone</button></div>`;
}
function renderSetup(){
  const el = $("#setupBody"), s = ST.status || {}, su = s.setup || {}, info = SU.info;
  const aside = `<div class="setupa">${IGLOO_MARK}<div class="logo">IGLOO<b>.</b></div><p style="margin:0;color:#d6d9e2">Games where every character is voiced by an AI that runs on your own computer.</p><ul><li>Private. Nothing you type leaves this machine.</li><li>Free to run. No account, no subscription, no cloud bill.</li><li>Play on your phone too, through this computer.</li></ul></div>`;
  const model = k => ST.models.find(m => m.key === k) || {key:k, name:k, gb:0, tier:"desk", by:"", note:""};
  const running = ["engine", "starter", "model", "switch"].includes(su.phase);
  let body;
  if (!info || !ST.models.length) body = `<div><span class="stk">Welcome</span><h2 id="setupT">Looking at this computer…</h2></div>${SU.err ? `<p class="dn" role="alert">${esc(SU.err)}</p><div class="row"><button type="button" class="ghost" data-st="su:close">Close</button></div>` : ""}`;
  else if (!running && su.phase !== "done" && su.phase !== "stopped"){
    const rec = info.recommend, pick = model(SU.model || rec.best), starter = model(rec.starter), quick = pick.key !== starter.key && !pick.installed;
    const total = (pick.installed ? 0 : pick.gb) + (quick && !starter.installed ? starter.gb : 0);
    const opt = (key, on, title, sub, can = true) => `<div class="optrow"><button type="button" class="sw ${on && can ? "on" : ""}" role="switch" aria-checked="${!!(on && can)}" aria-label="${esc(title)}" data-st="su:${key}" ${can ? "" : "disabled"}></button><span><b style="font-weight:600">${title}</b><div class="small">${sub}</div></span></div>`;
    body = `<div><span class="stk">Welcome</span><h2 id="setupT">Set up in one step</h2></div>
      <div class="hwbox"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg><div><b>${esc(info.hardware.summary)}</b><div class="small">${esc(rec.why)}</div></div></div>
      <div class="pickbox"><div class="row" style="justify-content:space-between"><span class="stk">${SU.model && SU.model !== rec.best ? "Your choice" : "Best model for this computer"}</span>${tierPill(pick.tier)}</div><b>${esc(pick.name)}</b>
        <div class="small">${esc(pick.by)} · ${pick.gb} GB download. ${esc(pick.note)}</div>
        ${quick ? `<div class="small" style="color:var(--ink)">You'll be playing after the first ${starter.gb} GB. A small starter model (${esc(starter.name)}) arrives first, then this one takes over by itself.</div>` : ""}
        ${SU.change ? `<select id="suModel" aria-label="Model">${ST.models.filter(m => m.source === "download" && !m.custom).map(m => `<option value="${esc(m.key)}" ${m.key === pick.key ? "selected" : ""}>${esc(ST.tiers[m.tier]?.name || m.tier)} · ${esc(m.name)} · ${m.gb} GB${m.key === rec.best ? " · recommended" : ""}</option>`).join("")}</select>` : `<a href="#" class="small" data-st="su:change">Choose a different model</a>`}</div>
      <div style="display:grid;gap:12px">
        ${opt("lan", SU.lan, "Let my phone play through this computer", "Over an encrypted WireGuard tunnel. Only phones you add can connect.")}
        ${info.app.shell ? opt("updates", SU.updates, "Keep Igloo up to date", "New versions install themselves when you quit.") : ""}
        ${info.app.shell ? opt("autostart", SU.autostart, "Start when I log in", info.app.canAutostart ? "It waits quietly in the tray, so your phone can always play." : "Available in the installed app.", info.app.canAutostart) : ""}
      </div>
      ${SU.err ? `<p class="small dn" role="alert" style="margin:0">${esc(SU.err)}</p>` : ""}
      <div class="row"><button type="button" class="go" data-st="su:go" style="flex:1 1 240px;min-height:50px;font-size:18px">${total ? `Download and set up · ${total.toFixed(1)} GB` : "Set up"}</button><button type="button" class="ghost" data-st="su:skip" style="min-height:50px">I'll choose myself</button></div>
      <p class="small" style="margin:0">The model downloads from Hugging Face and is stored on this computer. After that, nothing you type leaves it.</p>`;
  } else {
    const pick = model(su.pick), starter = su.starter ? model(su.starter) : null, run = s.running, order = ["engine", "starter", "model", "switch", "done"], at = order.indexOf(su.phase);
    const step = (state, n, title, sub) => `<li class="${state}"><span class="n">${state === "done" ? "✓" : n}</span><div><b style="font-weight:600">${title}</b>${sub ? `<div class="small">${sub}</div>` : ""}</div></li>`;
    const dlStep = (m, phase, n, label) => { const d = s.downloads?.[m.key], st = m.installed ? "done" : su.phase === phase ? "now" : at > order.indexOf(phase) ? "done" : "wait"; return step(st, n, `${label}: ${esc(m.name)}`, m.installed ? "Downloaded and checked." : d && !d.error ? dlBar(d) : st === "wait" ? `${m.gb} GB` : d?.error ? esc(d.error) : "Starting…"); };
    let n = 0;
    const steps = [step(su.phase === "engine" ? "now" : su.phase === "stopped" && !su.pick ? "wait" : "done", ++n, "Model engine", su.phase === "engine" ? (s.engine?.total ? `Downloading… ${Math.round(s.engine.done / s.engine.total * 100)}%` : "Getting ready…") : "llama.cpp, ready."),
      ...(starter ? [dlStep(starter, "starter", ++n, "Starter model")] : []), ...(su.pick ? [dlStep(pick, "model", ++n, starter ? "Your model" : "Model")] : []),
      step(su.phase === "done" ? "done" : su.phase === "switch" ? "now" : "wait", ++n, su.phase === "done" ? `${esc(pick.name)} is running` : "Start it up", su.phase === "switch" ? "Loading into memory…" : "")].join("");
    const head = su.phase === "done" ? ["All set", "You're ready to play"] : su.phase === "stopped" ? ["Paused", "Setup stopped"] : run ? ["Ready", "You can play now"] : ["Setting up", "Getting things ready…"];
    body = `<div><span class="stk">${head[0]}</span><h2 id="setupT">${head[1]}</h2>${run && su.phase !== "done" && su.phase !== "stopped" ? `<p class="small" style="margin:6px 0 0">${esc(run.name)} is running. ${su.pick && run.key !== su.pick ? `${esc(pick.name)} is still downloading and takes over by itself.` : ""}</p>` : ""}</div>
      <ol class="steps">${steps}</ol>
      ${su.phase === "stopped" ? `<p class="dn" role="alert" style="margin:0">${esc(su.error || "Something stopped the setup.")}</p>` : ""}
      ${setupPhone()}
      <div class="row">${su.phase === "stopped" ? `<button type="button" class="go" data-st="su:go" style="min-height:50px">Carry on</button>` : ""}<button type="button" class="${su.phase === "stopped" ? "ghost" : "go"}" data-st="su:play" ${run ? "" : "disabled"} style="flex:1 1 220px;min-height:50px;font-size:18px">${run ? "Start playing" : "Waiting for the first model…"}</button>${su.phase === "stopped" ? `<button type="button" class="ghost" data-st="su:close" style="min-height:50px">Close</button>` : ""}</div>
      ${running ? `<p class="small" style="margin:0">You can close this window. Downloads carry on, and the bar at the bottom shows progress.</p>` : ""}`;
  }
  // Keep what the player is doing: don't rebuild under an open list.
  if (document.activeElement?.id === "suModel") return;
  el.innerHTML = aside + `<div class="setupb">${body}</div>`;
}

/* ---------- the Models page ---------- */
/* Below this many tokens a second a reply stops feeling like conversation. Measured from real replies, not guessed. */
const SLOW = 8;
function stationRow(m){
  const admin = ST.level === "admin", d = m.download, busy = !!ST.status?.starting, best = ST.info?.recommend?.best === m.key && !m.installed, k = esc(m.key);
  const acts = m.running ? `<span class="pill hot">● Running</span>${admin ? `<button type="button" class="ghost sm" data-st="stop">Stop</button>` : ""}`
    : m.starting ? `<button type="button" class="go sm" disabled>Starting…</button>`
    : d && !d.error ? `<button type="button" class="ghost sm" data-st="pause:${k}">Pause</button>`
    : m.installed ? `<button type="button" class="go sm" data-st="run:${k}" ${busy ? "disabled" : ""}>Start</button>${admin && m.source === "download" ? `<button type="button" class="ghost sm" data-st="remove:${k}">Remove</button>` : ""}`
    : admin ? `<button type="button" class="${best ? "go" : "ghost"} sm" data-st="install:${k}">${d?.error && d.done ? "Resume" : "Install"}${m.gb ? ` · ${m.gb} GB` : ""}</button>${m.custom ? `<button type="button" class="ghost sm" data-st="remove:${k}">Forget</button>` : ""}` : "";
  return `<div class="srow ${m.running ? "on" : ""}">${tierPill(m.tier)}<div class="mi"><b>${esc(m.name)}</b>${best ? '<span class="rec">Best for this computer</span>' : ""}${m.source === "server" ? '<span class="tag" style="margin-left:8px">Your server</span>' : ""}
    <div class="small">${esc(m.by)}${m.gb ? ` · ${m.gb} GB` : ""}${m.tps ? ` · <b style="color:${m.tps < SLOW ? "var(--amber)" : "var(--ink)"}">${Math.round(m.tps)} tokens a second</b> on this computer` : ""}${m.note ? " · " + esc(m.note) : ""}</div>${d && !d.error ? dlBar(d) : ""}${d?.error ? `<div class="small dn" role="alert" style="margin-top:6px">${esc(d.error)}</div>` : ""}</div><div class="acts">${acts}</div></div>`;
}
function stationPanel(){
  if (MOCK) return "";
  if (!ST.on) return `<div class="sthero" style="margin-bottom:18px"><div class="swho"><div class="stk">Desktop app</div><div class="stn">Bigger models. Your phone as a second screen.</div><div class="small">The Igloo app keeps models on your computer's disk, runs them outside the browser so larger ones fit, and lets your phone play through it. One install, one press to set up.</div></div><div class="row"><a class="pill" href="${APP_RELEASES}" target="_blank" rel="noopener"><b>Get the app</b></a><button type="button" class="ghost sm" data-st="connect">It's already running: connect</button></div></div>`;
  if (ST.level === "none") return `<div class="sthero" style="margin-bottom:18px"><span class="pulse"></span><div class="swho"><div class="stk">Not paired</div><div class="stn">${esc(ST.name)}</div><div class="small">This device hasn't been paired with that computer yet.</div></div><div class="row"><button type="button" class="go sm" data-st="pair">Pair this device</button>${stSame() ? "" : `<button type="button" class="ghost sm" data-st="forget">Forget it</button>`}</div></div>`;
  const admin = ST.level === "admin", s = ST.status || {}, run = s.running, a = ST.app || {}, u = a.update || {}, pr = ST.pair && ST.pair.expires > Date.now() ? ST.pair : null;
  const list = [...ST.models].sort((x, y) => ST.order.indexOf(x.tier) - ST.order.indexOf(y.tier)), mine = list.filter(m => m.installed || m.download), rest = admin ? list.filter(m => !m.installed && !m.download) : [];
  const runAt = run ? list.findIndex(m => m.key === run.key) : -1, slower = runAt > 0 ? list.slice(0, runAt).reverse().find(m => m.source === "download" && m.tier !== list[runAt].tier) || list[runAt - 1] : null;
  const have = list.some(m => m.installed), idle = a.idleMin ? ` It frees its memory after ${a.idleMin >= 60 ? a.idleMin / 60 + " h" : a.idleMin + " minutes"} without a game.` : "";
  const hero = `<div class="sthero ${run ? "on" : ""}"><span class="pulse"></span><div class="swho"><div class="stk">${run ? "Now running" : s.starting ? "Starting" : admin ? "This computer" : esc(ST.name)}</div>
      <div class="stn">${run ? esc(run.name) : s.starting ? "Loading into memory…" : have ? "Asleep" : "No model yet"}</div>
      <div class="small">${run ? (admin ? `On this computer, outside the browser. Shared by this window, any browser here, and paired phones.${run.kind === "llama" ? idle : ""}` : `On ${esc(ST.name)}. Nothing is downloaded to this device.`) : have ? "It wakes by itself when a game asks for a line." : admin ? "One press picks the right model for this computer, downloads it and starts it." : `Finish setting up on ${esc(ST.name)} first.`}${s.waiting > 1 ? ` ${s.waiting} requests are waiting their turn.` : ""}${s.mock ? " <b>Demo backend:</b> replies are scripted." : ""}</div>
      ${run && s.tps && s.tps < SLOW && slower ? `<div class="small" style="margin-top:6px;color:var(--amber)">${esc(run.name)} manages about ${Math.round(s.tps)} tokens a second here, which makes characters slow to answer. ${esc(slower.name)} will feel quicker.${slower.installed ? "" : admin ? " It's in the list below." : ""}</div>` : ""}
      ${s.error && !run ? `<div class="small dn" role="alert" style="margin-top:6px">${esc(s.error)}</div>` : ""}${ST.note ? `<div class="small dn" role="alert" style="margin-top:6px">${esc(ST.note)}</div>` : ""}</div>
    <div class="row">${run && admin ? `<button type="button" class="ghost sm" data-st="stop">Stop</button>` : ""}${!have && admin ? `<button type="button" class="go" data-st="setup">Set up this computer</button>` : ""}</div></div>`;
  const hw = admin && ST.info ? `<p class="small" style="margin:10px 2px 0">This computer: <b style="color:var(--ink)">${esc(ST.info.hardware.summary)}</b>. ${esc(ST.info.recommend.why)}</p>` : "";
  const upText = !a.shell ? "Running without the app window." : !a.packaged ? "Running from source, so updates come from git." : u.state === "ready" ? `Version ${esc(u.version)} is downloaded and installs when you restart.` : u.state === "downloading" ? `Downloading version ${esc(u.version)}… ${u.percent}%` : u.state === "checking" ? "Checking for a newer version…" : u.state === "manual" ? `Version ${esc(u.version)} is out, but this copy can't replace itself. <a href="${esc(a.releases || APP_RELEASES)}" target="_blank" rel="noopener">Download it here.</a>` : u.state === "error" ? "Couldn't check for updates just now." : u.state === "current" ? "You have the latest version." : "";
  const tog = (key, on, can = true) => `<button type="button" class="sw ${on && can ? "on" : ""}" role="switch" aria-checked="${!!(on && can)}" data-st="app:${key}:${on ? "off" : "on"}" ${can ? "" : "disabled"}></button>`;
  const app = !admin ? "" : `<div class="sech">App</div><div class="srows">
      <div class="setrow"><div><b>Igloo ${esc(a.version || "")}</b><div class="small">Model engine: llama.cpp ${esc(a.engine || "")}. ${upText}</div></div>${u.state === "ready" ? `<button type="button" class="go sm" data-st="app:install">Restart to update</button>` : a.packaged ? `<button type="button" class="ghost sm" data-st="app:check">Check for updates</button>` : ""}</div>
      ${a.shell ? `<div class="setrow"><div><b>Keep the app up to date</b><div class="small">New versions download in the background and install when you quit.</div></div>${tog("updates", a.updates)}</div>
      <div class="setrow"><div><b>Start when I log in</b><div class="small">${a.canAutostart ? "The app waits in the tray, so your phone can play without you touching this computer." : "Available in the installed app."}</div></div>${tog("autostart", a.autostart, a.canAutostart)}</div>` : ""}
      <div class="setrow"><div><b>Free the model's memory when idle</b><div class="small">The next game wakes it again in a few seconds.</div></div><select data-stsel="idle" aria-label="Free memory after">${[[10, "After 10 minutes"], [20, "After 20 minutes"], [60, "After an hour"], [0, "Never"]].map(([v, t]) => `<option value="${v}" ${a.idleMin === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div class="setrow"><div><b>Carts on this computer</b><div class="small">${(n => `${n} ${n === 1 ? "cart" : "carts"}`)(ST.library.filter(x => x.kind === "cart").length)} in the library. Paired phones see them too.</div></div><button type="button" class="ghost sm" data-st="sync">Save my carts here</button></div></div>`;
  const tn = s.tunnel || {}, aw = tn.away || {}, wg = pr?.wg, prof = wg?.profiles.find(x => x.where === ST.where) || wg?.profiles[0];
  const steps = !pr ? `<div class="qr off">${s.phone ? "Press Add a phone" : "Phone play is off"}</div>
      <div style="flex:1 1 280px;display:grid;gap:10px">
        <p style="margin:0">Your phone becomes a second screen for every game here. It connects through a <b>WireGuard</b> tunnel: everything is encrypted, and only phones you add can reach this computer.</p>
        <div class="row"><button type="button" class="go sm" data-st="paircode:wg">Add a phone</button>${s.phone ? `<button type="button" class="ghost sm" data-st="phone:off">Turn phone play off</button>` : ""}</div>
        <p class="small" style="margin:0">The phone needs the free WireGuard app. <a href="#" data-st="paircode:wifi">Pair without it</a> (same Wi-Fi only, not encrypted).</p></div>`
    : wg ? `<div class="wgstep"><div class="stk">Step 1 · in the WireGuard app</div>${prof ? `<div class="qr big">${prof.qr}</div>` : `<div class="qr big off">This computer isn't on a network a phone can reach.</div>`}
        ${wg.profiles.length > 1 ? `<div class="row" role="group" aria-label="Where the phone will be">${wg.profiles.map(x => `<button type="button" class="${x === prof ? "go" : "ghost"} sm" data-st="where:${x.where}">${x.where === "home" ? "At home" : "Away from home"}</button>`).join("")}</div>` : ""}
        <p class="small" style="margin:0">Tap <b>+</b>, then <b>Create from QR code</b>, scan this and switch the tunnel on.${prof ? ` It connects to <span class="addr">${esc(prof.endpoint)}</span>${prof.where === "home" ? ", which works on your home Wi-Fi" : ", which works from anywhere"}.` : ""}${wg.profiles.length > 1 ? " You can add both and switch between them in the app." : ""}</p></div>
      <div class="wgstep"><div class="stk">Step 2 · with the phone's camera</div><div class="qr">${pr.qr}</div>
        <p class="small" style="margin:0">Open the link it shows. The phone is paired and ready to play.<br>No camera? Open <span class="addr">${esc(wg.url)}</span> and enter <span class="pcode" style="font-size:16px">${esc(pr.code)}</span></p>
        ${wg.error || tn.error ? `<p class="small dn" role="alert" style="margin:0">${esc(wg.error || tn.error)}</p>` : tn.fetch ? `<p class="small" style="margin:0">Getting the WireGuard helper…</p>` : ""}
        <div class="row"><button type="button" class="ghost sm" data-st="paircode:wg">New codes</button><button type="button" class="ghost sm" data-st="pairdone">Done</button></div>
        <p class="small" style="margin:0">These codes carry this phone's key. They work once and expire in fifteen minutes.</p></div>`
    : `${pr.qr ? `<div class="qr">${pr.qr}</div>` : `<div class="qr off">No network</div>`}
      <div style="flex:1 1 280px;display:grid;gap:10px">
        ${pr.qr ? `<ol><li>Point your phone's camera at the code.</li><li>Open the link it shows.</li><li>That's it. The phone is paired and ready to play.</li></ol><p class="small" style="margin:0">No camera? Open <span class="addr">${esc(pr.urls[0])}</span> and enter <span class="pcode">${esc(pr.code)}</span><br>The code works once and expires in five minutes.</p>`
          : `<p class="dn" style="margin:0">This computer isn't on a network a phone can reach. Connect it to Wi-Fi and try again.</p>`}
        <div class="row"><button type="button" class="ghost sm" data-st="paircode:wifi">New code</button><button type="button" class="ghost sm" data-st="pairdone">Done</button></div>
        <p class="small" style="margin:0">Without WireGuard this is plain http on your home network: fine at home, not for a café's Wi-Fi.</p></div>`;
  const awayText = !aw.on ? "Off. Your phone plays while it is on your home Wi-Fi."
    : aw.state === "trying" ? "Asking your router to open the tunnel's port…"
    : aw.state === "open" ? `On. Phones reach this computer at <span class="addr">${esc(aw.address)}</span>${aw.via === "manual" ? "" : `, opened by your router (${aw.via === "natpmp" ? "NAT-PMP" : "UPnP"})`}. Add the phone again to give it the Away profile.`
    : esc(aw.error || "");
  const phone = !admin ? "" : `<div class="sech">Play on your phone <span>Your phone shows the game; this computer does the thinking.</span></div>
    <div class="phonec ${wg ? "two" : ""}">${steps}</div>
    ${tn.on ? `<div class="srows" style="margin-top:10px">
      <div class="setrow"><div><b>Play away from home</b><div class="small ${aw.on && aw.state === "failed" ? "dn" : ""}">${awayText}</div>
        ${aw.on ? `<form data-stform="host" class="row" style="margin-top:8px"><input name="host" value="${esc(tn.host || "")}" placeholder="Or your home's address, e.g. myhome.duckdns.org" aria-label="Home address" style="flex:1 1 240px;min-width:0"><button class="ghost sm">Save</button></form><div class="small" style="margin-top:4px">Only UDP port ${tn.port} is opened, and WireGuard stays silent to anyone without a paired phone's key. If your home's address changes, use a dynamic-DNS name here.</div>` : ""}</div>
        <button type="button" class="sw ${aw.on ? "on" : ""}" role="switch" aria-checked="${!!aw.on}" aria-label="Play away from home" data-st="away:${aw.on ? "off" : "on"}"></button></div></div>` : ""}
    ${ST.devices.length ? `<div class="srows" style="margin-top:10px">${ST.devices.map(d => `<div class="setrow"><div><b>${esc(d.name)}</b><span class="tag" style="margin-left:8px">${d.via === "wireguard" ? "WireGuard" : "Wi-Fi, no tunnel"}</span><div class="small">Paired ${new Date(d.at).toLocaleDateString()} · last seen ${new Date(d.last).toLocaleString()}</div></div><button type="button" class="ghost sm" data-st="unpair:${esc(d.id)}">Remove</button></div>`).join("")}</div>` : ""}`;
  return `<div style="margin-bottom:8px">${hero}${hw}
    ${mine.length ? `<div class="sech">${admin ? "Installed" : "Models on " + esc(ST.name)}</div><div class="srows">${mine.map(stationRow).join("")}</div>` : ""}
    ${rest.length ? `<div class="sech">Available <span>Downloads resume if they're interrupted, and every file is checked.</span></div><div class="srows">${rest.map(stationRow).join("")}</div>` : ""}
    ${admin ? `<details data-keep="add" ${ST.open.has("add") ? "open" : ""} style="margin-top:12px"><summary class="small">Add another model, or use Ollama / LM Studio</summary>
      <form class="row" data-stform="add" style="margin-top:10px"><input name="repo" placeholder="Hugging Face GGUF repo, e.g. bartowski/Llama-3.2-1B-Instruct-GGUF" aria-label="Hugging Face repo" style="flex:1 1 280px"><button type="submit" class="ghost sm">Add to the list</button></form>
      <form class="row" data-stform="server" style="margin-top:10px"><input name="url" value="${esc(s.server || "")}" placeholder="http://localhost:11434/v1" aria-label="Address of a model server you already run" style="flex:1 1 280px"><button type="submit" class="ghost sm">${s.server ? "Update" : "Use this server's models"}</button></form>
      <p class="small" style="margin:8px 0 0">Models from a server you already run show up above and can be shared with your phone the same way.</p></details>` : ""}
    ${phone}${app}
    ${admin ? "" : `<div class="row" style="margin-top:16px"><button type="button" class="ghost sm" data-st="sync">Get carts from ${esc(ST.name)}</button><button type="button" class="ghost sm" data-st="forget">Unpair this device</button></div>`}</div>`;
}

/* ---------- the Developers page ---------- */
const hl = code => esc(code).replace(/(&quot;[^\n]*?&quot;)/g, '<span class="s">$1</span>').replace(/(^|\n)(\s*)(\/\/[^\n]*|# [^\n]*)/g, '$1$2<span class="c">$3</span>');
const codeBox = (title, code) => `<h4 class="hrow">${title}<button type="button" class="copy" data-copy>Copy</button></h4><pre class="code">${hl(code)}</pre>`;
function renderDev(){
  const el = $("#devBody"); if (!el) return;
  const base = ST.on ? ST.base : STATION_DEFAULT, live = ST.on && ST.level !== "none", run = ST.status?.running;
  el.innerHTML = `<div class="devhero"><span class="kick">For developers</span><h1>Build a game for Igloo</h1>
      <p class="lede">Your game asks for a line. The player's own computer writes it. No API key, no server, no bill, and it works the same in the app, in a browser tab and on a paired phone.</p>
      <div class="row"><span class="livepill"><span class="dot ${live ? "y" : ""}"></span>${live ? `Live at <b class="addr">${esc(base)}</b>${run ? ` · ${esc(run.name)}` : " · the model wakes on the first request"}` : `The desktop app isn't connected here`}</span>${live ? "" : `<a class="pill" href="${APP_RELEASES}" target="_blank" rel="noopener"><b>Get the app</b></a>`}</div></div>
    <div class="devgrid">
      <div class="panel">${codeBox("1 · One call", `const r = await fetch("${base}/ask", {
  method: "POST",
  headers: {"Content-Type": "application/json"},
  body: JSON.stringify({
    system: "You are Mags, a grumpy shopkeeper.",
    prompt: "Got any potions?"
  })
});
const {text} = await r.json();`)}<p class="small" style="margin:10px 0 0">That's the whole integration. Add <code>schema</code> (a JSON schema) and the answer also comes back parsed, as <code>data</code>.</p></div>
      <div class="panel">${codeBox("2 · Or one script tag", `<script src="${base}/sdk/igloo.js"><\/script>
<script type="module">
  const line = await igloo.chat([
    {role: "user", content: "Got any potions?"}
  ]);
  const mood = await igloo.classify(
    "I love this shop!", ["happy", "angry", "bored"]);
  igloo.save({gold: 12});
<\/script>`)}<p class="small" style="margin:10px 0 0">The same <code>igloo.*</code> calls exist inside the portal, so a game written this way can be uploaded unchanged.</p></div>
      <div class="panel">${codeBox("3 · Or any OpenAI client", `from openai import OpenAI

client = OpenAI(base_url="${base}/v1", api_key="local")
reply = client.chat.completions.create(
    model="local",
    messages=[{"role": "user", "content": "Got any potions?"}],
)
print(reply.choices[0].message.content)`)}<p class="small" style="margin:10px 0 0">Streaming, JSON schemas and <code>GET /v1/models</code> work the way you expect.</p></div>
    </div>
    <div class="sech">Try it <span>${live ? "This runs on the model on this computer, right now." : "Open this page in the desktop app to run it live."}</span></div>
    <div class="panel"><form class="row" data-stform="try"><input name="prompt" value="Describe a cursed sword in one sentence." aria-label="Prompt" style="flex:1 1 320px" ${live ? "" : "disabled"}><button type="submit" class="go sm" ${live ? "" : "disabled"}>Send</button></form><pre class="code" id="tryOut" style="margin-top:10px;white-space:pre-wrap;min-height:74px">${hl(`POST ${base}/ask\n{"prompt": "…"}`)}</pre></div>
    <div class="sech">What you can count on</div>
    <div class="facts">
      <div><b>Three routes, kept stable</b><span class="small"><code>POST /ask</code>, <code>POST /v1/chat/completions</code>, <code>GET /v1/models</code>. Nothing else to learn.</span></div>
      <div><b>It starts itself</b><span class="small">The first request wakes the player's model. You never ask anyone to press Start.</span></div>
      <div><b>One request at a time</b><span class="small">Requests queue in order, so two tabs or a phone and a desktop never fight over the GPU.</span></div>
      <div><b>Structured answers</b><span class="small">Pass a JSON schema and the model is constrained to it. No parsing prose.</span></div>
      <div><b>Tiers, not model names</b><span class="small">Players choose the model. <code>igloo.info()</code> tells you what's running if you want to adapt.</span></div>
      <div><b>Private by construction</b><span class="small">The app answers this computer, localhost pages and paired devices. Nothing is sent to a server of ours, because there isn't one.</span></div>
    </div>
    <div class="sech">Ship it</div>
    <div class="facts">
      <div><b>While you build</b><span class="small">Any page on <code>http://localhost</code> can call the app while it's open. No keys, no CORS setup.</span></div>
      <div><b>When it's ready</b><span class="small"><a href="#upload">Upload it</a> as a single HTML file. It runs sandboxed in the portal, on desktop and on paired phones.</span></div>
      <div><b>Not yet</b><span class="small">Games hosted on other websites can't reach a player's app. That needs a permission prompt we haven't built.</span></div>
    </div>`;
}

/* ---------- actions ---------- */
async function stationClick(t){
  const [act, arg] = (t.dataset.st || "").split(/:(.*)/s);
  try {
    if (act === "su"){
      if (arg === "change"){ SU.change = true; }
      else if (arg === "lan" || arg === "updates" || arg === "autostart"){ SU[arg] = !SU[arg]; }
      else if (arg === "close") return closeSetup(false);
      else if (arg === "phone"){ closeSetup(false); location.hash = "#console"; return stationClick({dataset:{st:"paircode:wg"}}); }
      else if (arg === "play") return closeSetup(true);
      else if (arg === "skip"){ await stFetch("/igloo/setup", {body:{skip:true}}); closeSetup(false); location.hash = "#console"; return stationRefresh(); }
      else if (arg === "go"){ t.disabled = true; SU.err = ""; try { await stFetch("/igloo/setup", {body:{model:SU.model || undefined, phone:SU.lan, updates:SU.updates, ...(SU.info?.app.canAutostart ? {autostart:SU.autostart} : {})}}); } catch (e) { SU.err = e.message; } await stationRefresh(); }
      return renderSetup();
    }
    if (act === "setup") return openSetup();
    if (act === "connect") return stationConnect();
    if (act === "pair") return openPairDlg();
    if (act === "forget") return stationForget();
    if (act === "sync") return stationSyncCarts();
    if (act === "install") await stFetch("/igloo/models/install", {body:{key:arg}});
    else if (act === "pause") await stFetch("/igloo/models/pause", {body:{key:arg}});
    else if (act === "remove") await stFetch("/igloo/models/" + encodeURIComponent(arg), {method:"DELETE"});
    else if (act === "stop") await stFetch("/igloo/stop", {method:"POST"});
    else if (act === "run"){ t.disabled = true; t.textContent = "Starting…"; DB.rt = "local"; save(); await stFetch("/igloo/run", {body:{key:arg}}); S.loaded = S.loaded === "local" ? null : S.loaded; await stationRefresh(); await loadRuntime("local"); }
    else if (act === "lan"){ await stFetch("/igloo/lan", {body:{on:arg === "on"}}); ST.pair = null; }
    else if (act === "paircode"){ ST.pair = await stFetch("/igloo/pair/start", {body:arg === "wifi" ? {via:"wifi", lan:true} : {via:"wireguard"}}); }
    else if (act === "pairdone") ST.pair = null;
    else if (act === "where") ST.where = arg;
    else if (act === "away"){ ST.pair = null; await stFetch("/igloo/tunnel", {body:{away:arg === "on"}}); }
    else if (act === "phone"){ ST.pair = null; await stFetch("/igloo/tunnel", {body:{on:false}}); await stFetch("/igloo/lan", {body:{on:false}}); }
    else if (act === "unpair") await stFetch("/igloo/devices/" + encodeURIComponent(arg), {method:"DELETE"});
    else if (act === "app"){ const [k, v] = arg.split(":"); ST.app = await stFetch("/igloo/app", {body:k === "install" ? {install:true} : k === "check" ? {check:true} : {[k]:v === "on"}}); if (k === "install") toast("Restarting to update…"); if (k === "check") toast("Checking for updates…"); }
  } catch (e) { toast(e.message); }
  await stationRefresh(); renderConsole();
}
document.addEventListener("click", e => {
  const t = e.target.closest("[data-st]"); if (t){ e.preventDefault(); stationClick(t); return; }
  const c = e.target.closest("[data-copy]");
  if (c){ const text = c.closest(".panel").querySelector("pre").textContent; (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => { c.textContent = "Copied"; setTimeout(() => { c.textContent = "Copy"; }, 1400); }).catch(() => toast("Select the text and copy it by hand")); }
});
document.addEventListener("change", async e => {
  if (e.target.id === "suModel"){ SU.model = e.target.value; e.target.blur(); return renderSetup(); }
  if (e.target.dataset?.stsel === "idle"){ try { ST.app = await stFetch("/igloo/app", {body:{idleMin:+e.target.value}}); } catch (err) { toast(err.message); } e.target.blur(); renderConsole(); }
});
document.addEventListener("submit", async e => {
  const f = e.target.closest("[data-stform]"); if (!f) return; e.preventDefault();
  if (f.dataset.stform === "try"){
    const out = $("#tryOut"), t0 = performance.now(); out.textContent = "Thinking…";
    try { const j = await stFetch("/ask", {body:{prompt:f.prompt.value, system:"Answer in one or two short sentences."}}); out.innerHTML = hl(JSON.stringify(j, null, 2)) + `\n<span class="c">// ${Math.round(performance.now() - t0)} ms, on this computer</span>`; stationRefresh(); }
    catch (err) { out.textContent = err.message; }
    return;
  }
  try {
    if (f.dataset.stform === "host"){ await stFetch("/igloo/tunnel", {body:{host:f.host.value}}); ST.pair = null; toast(f.host.value.trim() ? "Saved. Add the phone again to give it this address." : "Cleared"); }
    else if (f.dataset.stform === "add"){ const repo = f.repo.value.trim(); if (!repo) return; await stFetch("/igloo/models/add", {body:{repo}}); toast("Added. Press Install on its row."); }
    else { const j = await stFetch("/igloo/server", {body:{url:f.url.value.trim()}}); toast(j.models?.length ? `Found ${j.models.length} models on that server` : "Server removed"); }
  } catch (err) { toast(err.message); }
  document.activeElement?.blur?.(); await stationRefresh(); renderConsole();
});
document.addEventListener("toggle", e => { const k = e.target.dataset?.keep; if (k) ST.open[e.target.open ? "add" : "delete"](k); }, true);
document.addEventListener("pointerdown", () => { ST.down = true; }, true);
for (const ev of ["pointerup", "pointercancel"]) document.addEventListener(ev, () => { setTimeout(() => { ST.down = false; }, 60); }, true);
window.addEventListener("hashchange", () => { if (ST.on && location.hash === "#console") stationRefresh().then(renderConsole); });
