/* ---------- the club: coins, the avatar shop, the daily challenge, streaks, favourites and challenge links ----------
   All of it lives in this browser. The rules (what pays what, which cart is today's) are pure functions in src/meta.js. */
const COIN = `<svg viewBox="0 0 20 20" class="coin" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="#ffd166" stroke="#b8860b" stroke-width="1.5"/><path d="M10 5.5v9M7.5 7.5h4a1.5 1.5 0 010 3h-3a1.5 1.5 0 000 3h4" stroke="#8a6508" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>`;
const coinTxt = n => `${COIN}<b>${(+n || 0).toLocaleString()}</b>`;
function addCoins(n){ const p = PR(); p.coins = Math.max(0, (p.coins || 0) + Math.round(n)); save(); renderMeChip(); return p.coins; }

/* ---------- daily challenge ---------- */
const dailyPool = () => [...BUILTIN, ...COMMUNITY_CARTS].map(c => c.id);
function todayDaily(){ const d = dailyFor(dayKey(), dailyPool()); if (!d) return null; const c = cartById(d.id); return c ? {...d, cart:c, modInfo:dailyMod(d.mod)} : null; }
const dailyDone = () => PR().daily?.day === dayKey() ? PR().daily : null;
function renderDaily(){
  const d = todayDaily(), el = $("#featured"); if (!d || !el) return;
  const c = d.cart, done = dailyDone(), st = PR().streak || {}, alive = streakAlive(st, dayKey()), n = alive ? st.n || 0 : 0;
  el.innerHTML = `<div class="feat">${art(c)}<div class="ov"><span class="kick">Daily challenge · ${esc(d.modInfo.name)} · ${esc(genreName(c.genre))}</span><h1>${esc(c.title)}</h1><p class="lede">${esc(c.blurb)}</p>
    <div class="row dailyrow"><span class="chip">Today's twist: ${esc(d.modInfo.desc)}</span><span class="chip">${done ? `Done today · score ${done.score}${done.won ? " · won" : ""}` : `${COIN} 40 for a win, 20 for finishing`}</span><span class="chip ${n ? "hot" : ""}">${n ? `Day ${n} streak${st.last === dayKey() ? "" : " · play today to keep it"}` : "Play today to start a streak"}</span></div>
    <div class="row"><a href="#daily"><button class="go" tabindex="-1">${done ? "Play it again" : "Play today's challenge"}</button></a><a href="#info-${esc(c.id)}"><button class="ghost" tabindex="-1">Details and medals</button></a></div></div></div>`;
}
function playDaily(){ const d = todayDaily(); if (!d) return false; show("play"); newGame(applyDailyMod(d.cart, d.mod)); window.scrollTo(0, 0); return true; }

/* ---------- what a finished game pays ---------- */
function settle(c, e, sc, run){
  const p = PR(), today = dayKey(), own = USER_CARTS.some(x => x.id === c.id) || !!c.shared;
  const st = streakStep(p.streak, today); if (st.bumped) p.streak = {last:st.last, n:st.n, best:st.best};
  const firstDaily = !!c.daily && p.daily?.day !== today;
  if (c.daily && (firstDaily || sc > (p.daily.score || 0))) p.daily = {day:today, id:c.id, mod:c.daily, score:sc, won:firstDaily ? e.won : e.won || p.daily.won};
  const ch = G.challenge; let verdict = null, beat = false;
  if (ch){ verdict = challengeVerdict(sc, ch.score); p.beaten = p.beaten || {}; if (verdict === "beat" && !p.beaten[ch.key]){ p.beaten[ch.key] = 1; beat = true; } }
  const pay = coinsFor({won:e.won && !own, firstClear:e.firstClear && !own, medalPoints:own ? 0 : run.reduce((a, m) => a + m.points, 0), daily:firstDaily, streak:st.bumped ? st.n : 0, beatChallenge:beat});
  addCoins(pay.total);
  $("#endCoins").innerHTML = `<span class="coinline">${COIN}<b>+${pay.total}</b></span> <span class="small">${pay.parts.map(([l, n]) => `${esc(l)} ${n}`).join(" · ")}</span>`;
  $("#endChallenge").hidden = !ch;
  if (ch) $("#endChallenge").innerHTML = verdict === "beat" ? `<b class="up">You beat ${esc(ch.name)}'s ${ch.score}.</b> Send your score back and see if they can answer.` : verdict === "tied" ? `<b>Dead level with ${esc(ch.name)} on ${ch.score}.</b> One more go?` : `<b class="dn">${ch.score - sc} short of ${esc(ch.name)}'s ${ch.score}.</b> Play again to close the gap.`;
  $("#endShare").textContent = ch ? "Send your score back" : "Challenge a friend";
}

/* ---------- challenge links: your score on a cart, packed into a link someone else can try to beat ---------- */
const cleanAvatar = a => Object.fromEntries(Object.keys(AV).map(k => [k, clamp(Math.floor(+a?.[k]) || 0, 0, AV[k].length - 1)]));
async function shareChallenge(){
  const c = G?.cart; if (!c || !G.over) return;
  const sc = G.finalScore ?? 0, listed = !c.shared && !USER_CARTS.some(x => x.id === c.id);
  const src = listed ? null : (() => { const s = clone(c.src); delete s.id; return s; })();
  const url = siteBase() + "#x-" + await pack({id:listed ? c.id : undefined, cart:src || undefined, score:sc, name:PR().name || "A friend", av:PR().avatar, daily:c.daily || undefined});
  if (!await copyText(url, `Challenge link copied: beat ${sc} on ${c.title}.`)) prompt2("Copy this challenge link", url);
}
async function openChallenge(payload){
  try {
    const o = await unpack(payload); let c = null;
    if (o.id) c = cartById(String(o.id));
    if (!c && o.cart){ const v3 = sanitizeV3({...o.cart, id:undefined}); v3.id = "u-shared-" + hashId(JSON.stringify(o.cart)); c = runtimeCart(v3); c.shared = true; TEMP_CARTS[c.id] = c; }
    if (!c) throw new Error("unknown cart");
    if (o.daily && DAILY_MODS.some(m => m.id === o.daily)) c = applyDailyMod(c, o.daily);
    show("play"); newGame(c);
    G.challenge = {key:hashId(payload), score:Math.round(+o.score) || 0, name:String(o.name || "A friend").replace(/[<>&"']/g, "").slice(0, 24) || "A friend", av:cleanAvatar(o.av)};
    renderShareBar(c); window.scrollTo(0, 0);
  } catch (e) { console.error(e); toast("That challenge link is broken or incomplete."); location.hash = "#portal"; }
}

/* ---------- favourites ---------- */
const isFav = id => !!PR().favs?.[id];
function toggleFav(id){ const p = PR(); p.favs = p.favs || {}; if (p.favs[id]) delete p.favs[id]; else p.favs[id] = Date.now(); save(); return !!p.favs[id]; }
const favBtn = id => `<button type="button" class="fav ${isFav(id) ? "on" : ""}" data-fav="${esc(id)}" aria-pressed="${isFav(id)}" aria-label="${isFav(id) ? "Remove from favourites" : "Add to favourites"}">${isFav(id) ? "♥" : "♡"}</button>`;
document.addEventListener("click", e => {
  const b = e.target.closest("[data-fav]"); if (!b) return; e.preventDefault();
  const on = toggleFav(b.dataset.fav); document.querySelectorAll(`[data-fav="${CSS.escape(b.dataset.fav)}"]`).forEach(x => { x.classList.toggle("on", on); x.textContent = on ? "♥" : "♡"; x.setAttribute("aria-pressed", on); x.setAttribute("aria-label", on ? "Remove from favourites" : "Add to favourites"); });
  toast(on ? "Added to your favourites" : "Removed from your favourites");
});

/* ---------- the avatar shop ---------- */
const PART_NAMES = {eyes:"Eyes", mouth:"Mouth", hat:"Hats", acc:"Extras", frame:"Frames"};
const shopItems = () => Object.keys(PART_NAMES).flatMap(k => AV[k].map((o, i) => ({k, i, name:o[0], req:o[2]})).filter(x => x.req?.cost));
function buyItem(key){
  const [k, i] = key.split(":"), o = AV[k]?.[+i], p = PR(); if (!o?.[2]?.cost) return;
  p.owned = p.owned || {};
  if (!p.owned[key]){ if ((p.coins || 0) < o[2].cost) return toast(`${o[2].cost - (p.coins || 0)} more coins needed. Wins, medals and the daily challenge all pay.`); p.coins -= o[2].cost; p.owned[key] = Date.now(); toast(`${o[0]} is yours`); }
  p.avatar[k] = p.avatar[k] === +i ? 0 : +i; save(); renderMeChip(); renderShop();
}
function renderShop(){
  const p = PR(), items = shopItems(), owned = items.filter(x => p.owned?.[`${x.k}:${x.i}`]).length;
  $("#shopBody").innerHTML = `<div class="mehero"><div class="mebig">${avatarSVG(p.avatar, 96)}</div><div style="flex:1;min-width:0"><div class="shopbal">${coinTxt(p.coins)} <span class="small">coins</span></div>
      <p class="small" style="margin:6px 0 0">Coins come from playing: 5 for any finished game, more for wins, first clears, medals, the daily challenge, streaks and beating a friend's challenge. They only buy looks. ${owned} of ${items.length} items owned. Other avatar items unlock by levelling up and earning medals, on <a href="#me">your profile</a>.</p></div></div>`
    + Object.entries(PART_NAMES).map(([k, label]) => { const list = items.filter(x => x.k === k); return list.length ? `<div class="shelfh" style="margin-top:18px"><h2>${label}</h2></div><div class="shopgrid">${list.map(x => { const key = `${x.k}:${x.i}`, has = !!p.owned?.[key], on = p.avatar[k] === x.i;
        return `<div class="shopi ${on ? "on" : ""}">${avatarSVG({...p.avatar, [k]:x.i}, 72)}<b>${esc(x.name)}</b>${has ? `<button type="button" class="${on ? "ok" : "ghost"} sm" data-buy="${key}">${on ? "Wearing" : "Wear"}</button>` : `<button type="button" class="go sm" data-buy="${key}" ${(p.coins || 0) < x.req.cost ? 'aria-disabled="true"' : ""}>${COIN} ${x.req.cost}</button>`}</div>`; }).join("")}</div>` : ""; }).join("");
}
$("#shopBody").addEventListener("click", e => { const b = e.target.closest("[data-buy]"); if (b) buyItem(b.dataset.buy); });
$("#endShare").onclick = shareChallenge;
