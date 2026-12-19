/* ---------- the desktop app (desktop/station.mjs) ----------
   When this page is served by the app, or has been paired with it, the "local" runtime is the app: models are downloaded,
   stored and run on that computer, outside the browser. A phone on the same Wi-Fi loads this same page from the computer,
   pairs with a six-digit code, and plays through the computer's model. */
const STATION_DEFAULT = "http://127.0.0.1:7717";
async function stFetch(path, o = {}){
  let r;
  try { r = await fetch(ST.base + path, {method:o.method || (o.body ? "POST" : "GET"), headers:{...(o.body ? {"Content-Type":"application/json"} : {}), ...(DB.station.token ? {Authorization:"Bearer " + DB.station.token} : {})}, body:o.body ? JSON.stringify(o.body) : undefined, signal:o.signal}); }
  catch (e) { throw Object.assign(new Error(`Can't reach ${ST.name || "the desktop app"}. Is Cartridge Zone still open on that computer?`), {code:"offline"}); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok){ if (r.status === 401){ ST.level = "none"; } throw Object.assign(new Error(j.error?.message || `The desktop app answered ${r.status}.`), {status:r.status, code:j.error?.code}); }
  return j;
}
async function stationHello(base){
  const r = await fetch(base + "/cz/hello", {headers:DB.station.token ? {Authorization:"Bearer " + DB.station.token} : {}, signal:AbortSignal.timeout(2500)});
  const h = await r.json(); if (h.app !== "cartridge-zone-station") throw new Error("not a station");
  ST.on = true; ST.base = base; ST.level = h.level; ST.name = h.name || "your computer";
  if (!DB.station.seen || DB.station.base !== base){ DB.station.seen = 1; DB.station.base = base; DB.rt = "local"; save(); }
  return h;
}
/* Called once at start. Only looks where the app can actually be: the origin that served this page over plain http, or an
   address this browser was paired with before. The hosted site never probes a visitor's machine uninvited. */
async function stationBoot(){
  const same = location.protocol === "http:" ? location.origin : "";
  for (const base of [...new Set([same, DB.station.base].filter(Boolean))]){
    try { await stationHello(base); break; } catch {}
  }
  if (!ST.on) return false;
  if (ST.level === "none") openPairDlg();
  else stationRefresh().then(() => { stationPullCarts(); if (DB.rt === "local" && ST.status?.running && !S.loaded) loadRuntime("local"); });
  return true;
}
async function stationRefresh(){
  if (!ST.on || ST.level === "none") return;
  try {
    const j = await stFetch("/cz/models"); ST.models = j.models; ST.tiers = j.tiers; ST.order = j.order; ST.status = j.status; ST.name = j.status.name; ST.note = "";
    if (ST.level === "admin"){ ST.devices = (await stFetch("/cz/devices")).devices; }
    ST.library = (await stFetch("/cz/library")).items;
    if (S.loaded === "local" && !ST.status.running){ S.loaded = null; S.loadedModel = null; S.engine = null; }   // the model was stopped on the computer
    else if (S.loaded === "local") S.localModel = ST.status.running.name;
  } catch (e) { ST.note = e.message; if (e.code === "pair") openPairDlg(); }
  renderRt(); if (G) renderGate();
  const busy = ST.status && (ST.status.starting || Object.values(ST.status.downloads || {}).some(d => !d.error));
  clearTimeout(ST.poll); if (busy && $("#v-console").classList.contains("on")) ST.poll = setTimeout(stationRefresh, 900);
}
const stationGateText = () => { const r = ST.status?.running; return r ? `${r.name} is running on ${ST.name}. Nothing to download here.` : ST.models.some(m => m.installed) ? `Plays on ${ST.name}, outside this browser. Starting takes a few seconds.` : ST.level === "admin" ? "No model is installed on this computer yet. Pick one on the Console page." : `No model is installed on ${ST.name} yet. Install one there first.`; };
/* Make sure a model is running on the computer, starting the last one used if needed. Returns its name. */
async function stationReady(){
  if (ST.level === "none") throw Object.assign(new Error("Pair this device with your computer first."), {code:"pair"});
  progress(0.2, `Asking ${ST.name}…`); await stationRefresh();
  if (ST.note) throw new Error(ST.note);
  if (!ST.status.running){
    const have = ST.models.filter(m => m.installed), pick = have.find(m => m.key === ST.status.last) || have[0];
    if (!pick) throw new Error(ST.level === "admin" ? "No model is installed on this computer yet. Pick one on the Console page." : `No model is installed on ${ST.name} yet. Install one there first.`);
    progress(0.5, `Starting ${pick.name} on ${ST.name}. Large models take a minute to load…`);
    ST.status = await stFetch("/cz/run", {body:{key:pick.key}});
  }
  return ST.status.running.name;
}

/* ---------- pairing ---------- */
function openPairDlg(base){
  if (base) ST.base = base;
  $("#pairP").innerHTML = `On your computer, open Cartridge Zone, go to <b>Console</b> and press <b>Pair a device</b>. Type the six digits it shows.`;
  $("#pairName").value = $("#pairName").value || (PR().name ? PR().name + "'s " : "") + (/iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : /Android/.test(navigator.userAgent) ? "phone" : "browser");
  $("#pairStatus").textContent = ""; $("#pairDlg").hidden = false; setTimeout(() => $("#pairCode").focus(), 50);
}
$("#pairClose").onclick = () => { $("#pairDlg").hidden = true; };
$("#pairForm").onsubmit = async e => {
  e.preventDefault(); $("#pairGo").disabled = true; $("#pairStatus").textContent = "Checking…";
  try {
    const j = await stFetch("/cz/pair", {body:{code:$("#pairCode").value, name:$("#pairName").value}});
    DB.station = {base:ST.base, token:j.token, name:j.station, seen:1}; DB.rt = "local"; save();
    ST.on = true; ST.level = "play"; ST.name = j.station; $("#pairDlg").hidden = true; $("#pairCode").value = "";
    toast(`Paired with ${j.station}`); await stationRefresh(); stationPullCarts(); if ($("#v-console").classList.contains("on")) renderConsole();
    if (ST.status?.running || ST.models.some(m => m.installed)) loadRuntime("local");
  } catch (err) { $("#pairStatus").textContent = err.message; }
  $("#pairGo").disabled = false;
};
/* From the hosted site: the player says the app is running here, so look for it. The browser may ask permission to reach this computer. */
async function stationConnect(){
  try { ST.base = STATION_DEFAULT; const h = await stationHello(STATION_DEFAULT); if (h.level === "none") openPairDlg(); else { await stationRefresh(); loadRuntime("local"); } }
  catch (e) { ST.on = false; toast("No desktop app answered on this computer. Start Cartridge Zone and try again."); }
  renderConsole();
}
function stationForget(){ DB.station = {base:"", token:"", name:"", seen:0}; if (DB.rt === "local") DB.rt = "pocket"; save(); if (S.loaded === "local"){ S.loaded = null; S.loadedModel = null; S.engine = null; } ST.on = false; ST.level = "none"; renderRt(); renderConsole(); toast("Disconnected from the desktop app"); }

/* ---------- carts kept on the computer: made on the desktop, there on the phone ---------- */
async function stationPullCarts(){
  if (!ST.on || ST.level === "none") return 0;
  let n = 0;
  for (const it of ST.library.filter(x => x.kind === "cart" && !DB.carts.some(c => c.id === x.id))){
    try { const o = await stFetch("/cz/library/" + encodeURIComponent(it.id)); DB.carts.push(sanitizeV3(o.cart)); n++; } catch (e) { console.warn("Skipped a library cart", e); }
  }
  if (n){ save(); loadUserCarts(); if (/^#?(mine|portal|$)/.test(location.hash.slice(1) || "portal")) route(); }
  return n;
}
async function stationSyncCarts(){
  let up = 0;
  if (ST.level === "admin") for (const c of DB.carts) if (!ST.library.some(x => x.id === c.id)){ try { await stFetch("/cz/library", {body:{id:c.id, kind:"cart", title:c.title, cart:c}}); up++; } catch (e) { console.warn(e); } }
  await stationRefresh(); const down = await stationPullCarts();
  toast(up || down ? `${up ? up + " saved to this computer" : ""}${up && down ? ", " : ""}${down ? down + " added here" : ""}` : "Carts are already in step"); renderConsole();
}

/* ---------- the Console panel ---------- */
const stPct = d => d.total ? Math.min(100, Math.round(d.done / d.total * 100)) : 0;
function stationCard(m){
  const admin = ST.level === "admin", d = m.download, busy = !!ST.status?.starting;
  const btn = m.running ? `<button type="button" class="ok sm" disabled>Running</button>${admin ? `<button type="button" class="ghost sm" data-st="stop">Stop</button>` : ""}`
    : m.starting ? `<button type="button" class="go sm" disabled>Starting…</button>`
    : d && !d.error ? `<button type="button" class="go sm" disabled>${d.total ? `${stPct(d)}% of ${(d.total / 1e9).toFixed(1)} GB` : "Looking it up…"}</button><button type="button" class="ghost sm" data-st="pause:${esc(m.key)}">Pause</button>`
    : m.installed ? `<button type="button" class="go sm" data-st="run:${esc(m.key)}" ${busy ? "disabled" : ""}>Start</button>${admin && m.source === "download" ? `<button type="button" class="ghost sm" data-st="remove:${esc(m.key)}">Remove</button>` : ""}`
    : admin ? `<button type="button" class="go sm" data-st="install:${esc(m.key)}">${d?.error && d.done ? "Resume" : "Install"}${m.gb ? ` ${m.gb} GB` : ""}</button>${m.custom ? `<button type="button" class="ghost sm" data-st="remove:${esc(m.key)}">Forget</button>` : ""}` : `<span class="small">Not installed on ${esc(ST.name)}.</span>`;
  return `<div class="mcard ${m.running ? "on" : ""}"><div class="row" style="gap:6px"><span class="tag tabletop">${esc(ST.tiers[m.tier]?.name || m.tier)}</span>${m.installed && m.source === "download" ? '<span class="tag" style="background:#0005;color:var(--lime)">Installed</span>' : ""}${m.source === "server" ? '<span class="tag">Your server</span>' : ""}</div>
    <h3>${esc(m.name)}</h3><div class="small">${esc(m.by)}${m.gb ? ` · ${m.gb} GB on disk` : ""}</div><p class="small">${esc(m.note)}</p>${d && !d.error && d.total ? `<div class="bar" style="display:block"><i style="width:${stPct(d)}%"></i></div>` : ""}${d?.error ? `<p class="small dn" role="alert">${esc(d.error)}</p>` : ""}<div class="row">${btn}</div></div>`;
}
function stationPanel(){
  if (MOCK) return "";
  if (!ST.on) return `<div class="panel" style="margin-bottom:18px"><h4>Desktop app</h4><p class="small" style="margin:0 0 10px">The Cartridge Zone desktop app keeps models on your computer's disk, runs them outside the browser (so larger ones fit), and lets your phone play through this computer. If it's running here, connect to it. Your browser may ask for permission to reach this computer.</p><button type="button" class="ghost sm" data-st="connect">Connect to the desktop app</button></div>`;
  if (ST.level === "none") return `<div class="panel" style="margin-bottom:18px"><h4>Desktop app</h4><p style="margin:0 0 10px">${esc(ST.name)} is there, but this device isn't paired with it yet.</p><div class="row"><button type="button" class="go sm" data-st="pair">Pair this device</button><button type="button" class="ghost sm" data-st="forget">Forget it</button></div></div>`;
  const admin = ST.level === "admin", s = ST.status || {}, run = s.running, pr = ST.pair && ST.pair.expires > Date.now() ? ST.pair : null;
  const list = [...ST.models].sort((a, b) => ST.order.indexOf(a.tier) - ST.order.indexOf(b.tier));
  const shown = admin ? list : list.filter(m => m.installed);
  return `<div class="panel" style="margin-bottom:18px;border-color:var(--lime)"><h4>${admin ? "This computer" : esc(ST.name)} · desktop app</h4>
    <p style="margin:0 0 6px">${run ? `<b>${esc(run.name)}</b> is running${admin ? " here, outside the browser" : ` on ${esc(ST.name)}`}.` : s.starting ? "A model is starting…" : "No model is running yet."}${s.waiting > 1 ? ` ${s.waiting} requests are waiting their turn.` : ""}${s.mock ? " <b>Demo backend:</b> replies are scripted." : ""}</p>
    ${s.error && !run ? `<p class="small dn" role="alert" style="margin:0 0 6px">${esc(s.error)}</p>` : ""}${ST.note ? `<p class="small dn" role="alert" style="margin:0 0 6px">${esc(ST.note)}</p>` : ""}
    <p class="small" style="margin:0 0 12px">${admin ? "Models here are files on this computer's disk, run by llama.cpp. They are shared by this window, any browser on this computer, and devices you pair." : "Games you play on this device are voiced by that computer's model. Nothing is downloaded here."}</p>
    <div class="mcards">${shown.map(stationCard).join("") || `<p class="small">Nothing is installed on ${esc(ST.name)} yet.</p>`}</div>
    ${admin ? `<details style="margin-top:14px"><summary class="small">Add a model, or use Ollama / LM Studio</summary>
      <form class="row" data-stform="add" style="margin-top:10px"><input name="repo" placeholder="Hugging Face GGUF repo, e.g. bartowski/Llama-3.2-1B-Instruct-GGUF" aria-label="Hugging Face repo" style="flex:1 1 280px"><button type="submit" class="ghost sm">Add to the list</button></form>
      <form class="row" data-stform="server" style="margin-top:10px"><input name="url" value="${esc(s.server || "")}" placeholder="http://localhost:11434/v1" aria-label="Address of a model server you already run" style="flex:1 1 280px"><button type="submit" class="ghost sm">${s.server ? "Update" : "Use this server's models"}</button></form>
      <p class="small" style="margin:8px 0 0">Models from a server you already run show up above and can be shared with your phone the same way.</p></details>
    <div class="shelfh" style="margin-top:20px"><h2 style="font-size:22px">Play on your phone</h2><span class="small">Same Wi-Fi. Your phone shows the game; this computer does the thinking.</span></div>
    <div class="row" style="align-items:center"><button type="button" class="${s.lan?.on ? "ok" : "go"} sm" data-st="lan:${s.lan?.on ? "off" : "on"}">${s.lan?.on ? "Phone play is on" : "Turn on phone play"}</button>${s.lan?.on ? `<button type="button" class="go sm" data-st="paircode">Pair a device</button>` : ""}<span class="small">${s.lan?.on ? "Press again to turn it off." : "Off: only this computer can reach the app."}</span></div>
    ${s.lan?.on ? `<p style="margin:10px 0 0">On your phone, open <b>${(s.lan.urls || []).map(esc).join("</b> or <b>") || "this computer's address"}</b>${pr ? ` and enter <b style="font:700 26px ui-monospace,Menlo,monospace;letter-spacing:.15em;color:var(--lime)">${esc(pr.code)}</b>` : ""}.</p>${pr ? `<p class="small" style="margin:4px 0 0">The code works once and expires in five minutes.</p>` : ""}<p class="small" style="margin:6px 0 0">On your home network this is plain http: fine at home, not for a café's Wi-Fi.</p>` : ""}
    ${ST.devices.length ? `<div style="margin-top:10px">${ST.devices.map(d => `<div class="brow"><span><b>${esc(d.name)}</b> <span class="small">· paired ${new Date(d.at).toLocaleDateString()} · last seen ${new Date(d.last).toLocaleString()}</span></span><button type="button" class="ghost sm" data-st="unpair:${esc(d.id)}">Remove</button></div>`).join("")}</div>` : ""}` : ""}
    <div class="row" style="margin-top:16px;align-items:center"><button type="button" class="ghost sm" data-st="sync">${admin ? "Keep my carts on this computer" : "Get carts from " + esc(ST.name)}</button><span class="small">${(n => `${n} ${n === 1 ? "cart" : "carts"}`)(ST.library.filter(x => x.kind === "cart").length)} in the computer's library.${admin ? "" : ` <a href="#" data-st="forget">Unpair this device</a>`}</span></div></div>`;
}
async function stationClick(t){
  const [act, arg] = (t.dataset.st || "").split(/:(.*)/s);
  try {
    if (act === "connect") return stationConnect();
    if (act === "pair") return openPairDlg();
    if (act === "forget") return stationForget();
    if (act === "sync") return stationSyncCarts();
    if (act === "install") await stFetch("/cz/models/install", {body:{key:arg}});
    else if (act === "pause") await stFetch("/cz/models/pause", {body:{key:arg}});
    else if (act === "remove") await stFetch("/cz/models/" + encodeURIComponent(arg), {method:"DELETE"});
    else if (act === "stop") await stFetch("/cz/stop", {method:"POST"});
    else if (act === "run"){ t.disabled = true; t.textContent = "Starting…"; DB.rt = "local"; save(); await stFetch("/cz/run", {body:{key:arg}}); S.loaded = S.loaded === "local" ? null : S.loaded; await stationRefresh(); await loadRuntime("local"); }
    else if (act === "lan"){ await stFetch("/cz/lan", {body:{on:arg === "on"}}); ST.pair = null; }
    else if (act === "paircode") ST.pair = await stFetch("/cz/pair/start", {method:"POST"});
    else if (act === "unpair") await stFetch("/cz/devices/" + encodeURIComponent(arg), {method:"DELETE"});
  } catch (e) { toast(e.message); }
  await stationRefresh(); renderConsole();
}
document.addEventListener("click", e => { const t = e.target.closest("[data-st]"); if (t){ e.preventDefault(); stationClick(t); } });
document.addEventListener("submit", async e => {
  const f = e.target.closest("[data-stform]"); if (!f) return; e.preventDefault();
  try {
    if (f.dataset.stform === "add"){ const repo = f.repo.value.trim(); if (!repo) return; await stFetch("/cz/models/add", {body:{repo}}); toast("Added. Press Install on its card."); }
    else { const j = await stFetch("/cz/server", {body:{url:f.url.value.trim()}}); toast(j.models?.length ? `Found ${j.models.length} models on that server` : "Server removed"); }
  } catch (err) { toast(err.message); }
  await stationRefresh(); renderConsole();
});
window.addEventListener("hashchange", () => { if (ST.on && location.hash === "#console") stationRefresh().then(renderConsole); });
