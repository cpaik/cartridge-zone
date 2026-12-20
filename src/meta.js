/*META-START*/
/* The platform's own rules: the daily challenge, streaks, coins, challenge links, and turning a model's rough draft into a valid cart.
   Pure, like rules.js: no DOM, no model, no clock unless one is passed in. */
const hash32 = s => { let h = 2166136261; for (let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const dayNumOf = key => Math.round(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) / 864e5);

/* ---------- daily challenge: one cart and one twist per day, the same for everybody ---------- */
const DAILY_MODS = [
  {id:"classic", name:"Straight up", desc:"The cart exactly as its maker built it."},
  {id:"sprint", name:"Sprint", desc:"Two fewer turns than usual."},
  {id:"cold", name:"Cold open", desc:"You start on the back foot."},
  {id:"blind", name:"No training wheels", desc:"No suggested lines and no hints."}
];
const dailyMod = id => DAILY_MODS.find(m => m.id === id) || DAILY_MODS[0];
function dailyFor(key, ids){
  const pool = [...new Set(ids)].sort(); if (!pool.length) return null;
  const n = hash32("cartridge-zone daily " + key);
  return {day:key, id:pool[n % pool.length], mod:DAILY_MODS[(n >>> 9) % DAILY_MODS.length].id};
}
/* A twist never edits the cart; it returns a copy of the compiled cart with a few numbers moved. */
function applyDailyMod(c, modId){
  const d = {...c, stats:c.stats.map(s => ({...s})), daily:dailyMod(modId).id};
  if (d.daily === "sprint") d.turns = Math.max(3, c.turns - 2);
  if (d.daily === "cold"){
    const m = d.stats[0];
    if (c.engine === "social") m.start = m.bad ? Math.min(m.start + 10, (m.loseAbove ?? 100) - 5) : Math.max(m.start - 10, (m.loseBelow ?? 0) + 5);
    if (c.engine === "dice") m.start = Math.max(1, m.start - 3);
    if (c.engine === "barter"){ const p = d.stats.find(s => s.key === "PATIENCE"); if (p) p.start = Math.max(20, p.start - 25); }
  }
  if (d.daily === "blind"){ d.noHints = true; d.sugg = []; }
  return d;
}

/* ---------- streaks and coins ---------- */
function streakStep(st, today){
  st = st || {}; if (st.last === today) return {last:st.last, n:st.n || 1, best:st.best || st.n || 1, bumped:false};
  const gap = st.last ? dayNumOf(today) - dayNumOf(st.last) : 99, n = gap === 1 ? (st.n || 0) + 1 : 1;
  return {last:today, n, best:Math.max(st.best || 0, n), bumped:true};
}
const streakAlive = (st, today) => !!(st && st.last && dayNumOf(today) - dayNumOf(st.last) <= 1);
const streakBonus = n => Math.min(50, 5 * n);
function coinsFor(r){
  const parts = [["Played", 5]];
  if (r.won) parts.push(["Won", 10]);
  if (r.firstClear) parts.push(["First clear", 15]);
  if (r.medalPoints) parts.push(["Medals", r.medalPoints]);
  if (r.daily) parts.push(["Daily challenge", r.won ? 40 : 20]);
  if (r.streak) parts.push([`Day ${r.streak} streak`, streakBonus(r.streak)]);
  if (r.beatChallenge) parts.push(["Beat a challenge", 15]);
  return {parts, total:parts.reduce((a, p) => a + p[1], 0)};
}
const challengeVerdict = (mine, theirs) => mine > theirs ? "beat" : mine === theirs ? "tied" : "short";

/* ---------- the cart wizard: a model's rough answers become a valid, playable cart ----------
   The model only fills in words. Every number, every meter and the shape of the cart come from here,
   and each rule is checked against its own example line so a draft is winnable before anyone edits it. */
const STOPWORDS = new Set("a an the i you me my your it its is are was were be been to of in on at and or but so if ok okay yes no not do does did have has had what how why who when where this that there here like just really very much can will would could should get got go going know think want need say said tell good bad nice well oh hi hey with for from about them they their she he her his him we our us all any some more most than then also too into out up down over".split(" "));
const stemPhrase = w => { w = w.toLowerCase().replace(/[^a-z0-9']/g, ""); const s = w.replace(/(ing|ies|ed|es|s|y)$/, ""); return s.length >= 5 && s !== w ? s + "*" : w; };
const keyWords = s => (String(s || "").toLowerCase().match(/[a-z']{4,}/g) || []).filter(w => !STOPWORDS.has(w));
function cleanPhrases(list){
  const out = [];
  for (let p of Array.isArray(list) ? list : String(list || "").split(/[,\n]/)){
    p = String(p).toLowerCase().replace(/[^a-z0-9#*' .-]/g, " ").replace(/\s+/g, " ").trim();
    if (p.length < 3 || p.length > 40 || STOPWORDS.has(p) || p.split(" ").length > 4) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out.slice(0, 14);
}
/* A sharp player and a careless one, played by code against a compiled conversation cart. Used to balance wizard drafts. */
const litPhrase = p => String(p).replace(/\*/g, "").replace(/#/g, "5").replace(/\s*\.\.\s*/g, " ").trim();
function simTalk(src, sharp){
  const c = compileCart(src), st = Object.fromEntries(c.stats.map(s => [s.key, s.start])), mem = {}, main = c.stats[0];
  const per = (src.rules || []).map(r => (r.phrases || []).slice(0, 3).map(litPhrase)), cands = [];
  per.forEach((ps, i) => ps.forEach(p => { cands.push(sharp ? `${p}, and what about you?` : `well, ${p}, you know`); if (sharp) per.forEach((qs, j) => { if (j > i) qs.slice(0, 2).forEach(q => cands.push(`${p} and ${q}. what about you?`)); }); }));
  const value = d => c.stats.reduce((a, s) => a + (d[s.key] || 0) * (s.bad ? -1 : 1) * (s === main ? 1.5 : 1), 0);
  for (let t = 1; t <= c.turns; t++){
    let best = null;
    for (const l of cands){ const m2 = JSON.parse(JSON.stringify(mem)), r = scoreSocial(c, l, m2), v = value(r.deltas); if (!best || (sharp ? v > best.v : v < best.v)) best = {v, r, m2}; }
    if (!best) return {turns:null};
    Object.assign(mem, best.m2);
    for (const s of c.stats) if (best.r.deltas[s.key]) st[s.key] = clampN(st[s.key] + best.r.deltas[s.key], s.min, s.max);
    for (const s of c.stats){
      if ((s.win != null && st[s.key] >= s.win) || (s.winBelow != null && st[s.key] <= s.winBelow)) return {turns:t, won:true};
      if ((s.loseBelow != null && st[s.key] <= s.loseBelow) || (s.loseAbove != null && st[s.key] >= s.loseAbove)) return {turns:t, won:false};
    }
  }
  return {turns:null, final:st[main.key]};
}
/* Lower a draft's win point until a sharp player wins with a couple of turns to spare: the hardest setting that is still fair. */
function balanceDraft(c){
  const m = c.meters[0];
  for (const win of [80, 75, 70, 65, 60, 55]){ m.win = win; const r = simTalk(c, true); if (r.won && r.turns <= c.turns - 2) break; }
  return c;
}
const WIZ_MOTIF = [["train", /train|station|night|snow|subway|journey/], ["fang", /vampire|blood|gothic|ghost|haunt|undead|bat\b|coffin/], ["bridge", /bridge|troll|goblin|toll|river|guard/], ["bazaar", /market|bazaar|merchant|shop|stall|trader|haggl|sell/], ["cafe", /coffee|cafe|café|barista|tea\b|bakery|diner|bar\b|pub\b/], ["castle", /castle|king|queen|knight|dragon|throne|wizard|tower/], ["forest", /forest|woods|witch|elf|druid|camp|wild|mountain/]];
const WIZ_COLORS = {train:["#1d2547", "#ff4f9a", "#ffd166"], fang:["#2a0a1c", "#c9184a", "#ffccd5"], bridge:["#12301c", "#b6f23a", "#f2c14e"], bazaar:["#3b1d0e", "#ff8a3d", "#ffd166"], cafe:["#2b1d14", "#ff8a3d", "#ffd166"], castle:["#1b1b2f", "#7c5cff", "#ffd166"], forest:["#0f2a1d", "#3fa66b", "#ffd166"], disk:["#16171b", "#ff5b1f", "#b6f23a"]};
function draftToCart(d, engineHint){
  d = d && typeof d === "object" ? d : {};
  const str = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const lines = (v, max, n) => (Array.isArray(v) ? v : String(v || "").split("\n")).map(x => str(x, n).replace(/^["“”'\-•\d.)\s]+|["“”']+$/g, "")).filter(x => x.length > 2).slice(0, max);
  const engine = ["social", "dice", "barter"].includes(d.engine) ? d.engine : ["social", "dice", "barter"].includes(engineHint) ? engineHint : "social";
  const name = str(d.character, 40).replace(/^(the character is|name:)\s*/i, "") || "Stranger";
  let persona = str(d.persona, 700);
  if (!persona) persona = `You are ${name}.`; else if (!/^you are\b/i.test(persona)) persona = `You are ${name}. ${persona}`;
  const all = [d.title, d.blurb, d.persona, d.scene, d.pitch].join(" ").toLowerCase();
  const motif = MOTIFS.includes(d.motif) ? d.motif : (WIZ_MOTIF.find(([, re]) => re.test(all)) || ["disk"])[0];
  const genre = GENRE_NAMES[d.genre] ? d.genre : engine === "dice" ? "tabletop" : /\b(date|dating|romance|flirt|crush|love)\b/.test(all) ? "dating" : /\b(mystery|murder|detective|suspect|clue|interrogat)/.test(all) ? "mystery" : "roleplay";
  const c = {v:3, title:str(d.title, 60) || `A Word With ${name}`, genre, engine, runtime:"pocket", look:{motif, colors:WIZ_COLORS[motif]}, character:name,
    blurb:str(d.blurb, 160), persona, voice:lines(d.voice, 4, 200), scene:str(d.scene, 400), opening:str(d.opening, 400) || "Well? Say something.",
    turns:engine === "dice" ? 12 : 10, style:{length:"short", creativity:0.8}, tags:cleanPhrases(d.tags).map(t => t.replace(/[^a-z0-9-]/g, "")).filter(Boolean).slice(0, 5)};
  const ending = (t, x, fallbackTitle, fallbackText, line) => ({title:str(t, 60) || fallbackTitle, text:str(x, 300) || fallbackText, line});
  if (engine === "social"){
    const rule = (r, i, good) => {
      const nm = str(r?.topic || r?.name, 60) || (good ? "Something they like" : "Something they hate"), example = str(r?.example, 160);
      let phrases = cleanPhrases(r?.phrases);
      if (phrases.length < 2) for (const w of keyWords(nm)) if (!phrases.includes(stemPhrase(w))) phrases.push(stemPhrase(w));
      // a rule must fire on its own example line; if it doesn't, borrow the example's most distinctive words
      if (example && !(phrasesRe(phrases) || /$^/).test(example)) for (const w of keyWords(example).sort((a, b) => b.length - a.length).slice(0, 2)) if (!phrases.includes(stemPhrase(w))) phrases.push(stemPhrase(w));
      let react = str(r?.reaction, 240); if (react && !/^you\b/i.test(react)) react = "";
      return {name:nm, phrases:phrases.slice(0, 16), unless:[], effects:{m1:good ? [8, 7, 6, 6, 5][i] ?? 5 : [-12, -10, -8, -8][i] ?? -8}, react:react || (good ? "You like that. Warm up and show it." : "You dislike that. Cool off and let it show."), example};
    };
    let likes = (Array.isArray(d.likes) ? d.likes : []).slice(0, 5).map((r, i) => rule(r, i, true)).filter(r => r.phrases.length);
    // a phrase can't both please and offend: what the character likes wins, and a dislike left with nothing to match is dropped
    const liked = new Set(likes.flatMap(r => r.phrases));
    const dislikes = (Array.isArray(d.dislikes) ? d.dislikes : []).slice(0, 4).map((r, i) => rule(r, i, false)).map(r => ({...r, phrases:r.phrases.filter(p => !liked.has(p))})).filter(r => r.phrases.length);
    if (!likes.length) likes = [rule({topic:"Kindness", phrases:["thank*", "please", "sorry", "kind of you", "lovely", "appreciate"], example:"Thank you, that's kind of you."}, 0, true)];
    c.meters = [{id:"m1", label:str(d.meter, 20) || (genre === "dating" ? "Affection" : genre === "mystery" ? "Trust" : "Respect"), goal:"up", start:30, win:80, lose:5, drift:0, step:16, color:WIZ_COLORS[motif][1]}];
    const ex = rs => rs.map(r => r.example).filter(Boolean);
    c.rules = [...likes, ...dislikes].map(({example, ...r}) => r);
    c.examples = {good:ex(likes).slice(0, 4), bad:ex(dislikes).slice(0, 4), neutral:["It's getting late.", "ok"]};
    const mixed = []; const g = ex(likes), b = ex(dislikes); for (let i = 0; i < Math.max(g.length, b.length); i++){ if (g[i]) mixed.push(g[i]); if (b[i]) mixed.push(b[i]); }
    c.sugg = [...mixed, ...lines(d.suggestions, 6, 160)].filter((x, i, a) => a.indexOf(x) === i).slice(0, 12);
    balanceDraft(c);
    c.endings = {win:ending(d.win_title, d.win_text, "You won them over", `${name} is on your side.`, "You've been won over. Say so, warmly, in your own way."),
      lose:ending(d.lose_title, d.lose_text, "That went badly", `${name} has had enough of you.`, "You've had enough. End the conversation coldly."),
      timeout:ending("", "", "Out of time", "The moment passes.", "Time is up. Say a brief goodbye.")};
  }
  if (engine === "dice"){
    c.dice = {...DICE_DEFAULTS, foe:str(d.foe, 30) || name, place:str(d.place, 30) || "gate", cur:str(d.currency, 16).toLowerCase() || "gold"};
    c.sugg = [...lines(d.suggestions, 6, 160), "I draw my weapon and attack.", "Surely we can talk about the price?", "I sneak past while they're distracted.", "I search the ground for anything useful.", `I offer half the ${c.dice.cur} I have.`].slice(0, 10);
    c.endings = {timeout:ending("", "", "Out of time", `${c.dice.foe} is still in your way.`, "Time is up. Send the player away.")};
  }
  if (engine === "barter"){
    const price = Math.round(clampN(+d.price || 240, 40, 5000));
    c.barter = {...BARTER_DEFAULTS, item:str(d.item, 40) || "curio", cur:str(d.currency, 16).toLowerCase() || "crowns", price, budget:Math.round(price * 0.4), floor:Math.round(price * 0.3)};
    c.sugg = [...lines(d.suggestions, 6, 160), `It's lovely. Where did the ${c.barter.item} come from?`, `Would you take ${Math.round(price * 0.25)}?`, `I can do ${Math.round(price * 0.38)}, and that's generous.`, "I could trade you my pocket watch.", "That's daylight robbery.", "Deal."].slice(0, 10);
    c.endings = {lose:ending(d.lose_title, d.lose_text, "Thrown out", `${name} is done haggling with you.`, "You've lost patience. Send the player away."), timeout:ending("", "", "Closing time", "The shutters come down.", "It's closing time. Say goodbye.")};
  }
  return sanitizeV3(c);
}
const guessEngine = pitch => { const p = String(pitch || "").toLowerCase(); return /\b(haggl\w*|bargain\w*|merchant|shopkeeper|pawn\w*|buy\w*|sell\w*|price|barter\w*)\b/.test(p) ? "barter" : /\b(fight\w*|battle|guard\w*|monster|dragon|troll|goblin|ogre|duel|dice|d20|bandit\w*|get past|sneak\w*)\b/.test(p) ? "dice" : "social"; };
/* The scripted demo has no model, so it drafts from the words of the pitch alone. */
function mockDraft(pitch, engine){
  const p = String(pitch || "").trim() || "a grumpy lighthouse keeper who loves storms";
  const m = p.match(/\b(?:a|an|the)\s+((?:(?!who\b|that\b|which\b|with\b|in\b|at\b|on\b|and\b)[a-z-]+\s+){0,2}(?!who\b|that\b|which\b|with\b|in\b|at\b|on\b|and\b)[a-z-]+)/i), who = (m ? m[1] : "stranger").trim().replace(/\b\w/g, x => x.toUpperCase());
  const ws = keyWords(p).filter((w, i, a) => a.indexOf(w) === i && !who.toLowerCase().split(" ").includes(w) && !/^(haggl|bargain|sells?$|win$|before|spoken|anyone|year)/.test(w)), t = ws.slice(0, 3);
  const sold = (p.match(/\b(?:sells?|selling|buy(?:ing)?|for)\s+(?:an?\s+|the\s+|her\s+|his\s+)?([a-z-]+(?:\s(?!in\b|at\b|on\b|who\b|and\b)[a-z-]+)?)/i) || [])[1];
  return {pitch:p, engine, title:("A Word With the " + who).slice(0, 60), character:"The " + who, blurb:p.slice(0, 150),
    persona:`You are the ${who.toLowerCase()} from this idea: ${p.slice(0, 300)} You are wary of strangers but can be won over.`,
    voice:["Hm. You're still here.", "Say that again, slower.", "Well. That I didn't expect."], opening:"Didn't expect company. What do you want?",
    likes:[...t.map(w => ({topic:w[0].toUpperCase() + w.slice(1), phrases:[stemPhrase(w), w], example:`Tell me about the ${w}.`, reaction:"You brighten: they asked about something you care about."})),
      {topic:"Patience", phrases:["no rush", "take your time", "i can wait", "whenever you're ready"], example:"No rush, take your time.", reaction:"You relax. Nobody has been patient with you in a long while."},
      {topic:"Honest questions", phrases:["how did you", "what was it like", "tell me about", "why do you"], example:"How did you end up here?", reaction:"You're pleased to be asked. Answer with one real detail."}].slice(0, 5),
    dislikes:[{topic:"Being rushed", phrases:["hurry", "quick*", "no time", "get on with it"], example:"Hurry up, I've got no time for this.", reaction:"You hate being rushed. Slow down on purpose."}, {topic:"Insults", phrases:["boring", "stupid", "weird*", "pathetic"], example:"This is boring and so are you.", reaction:"You're stung. Go cold."}],
    win_title:"Won over", win_text:`The ${who.toLowerCase()} decides you're all right.`, lose_title:"Shown the door", lose_text:`The ${who.toLowerCase()} stops answering.`,
    foe:"The " + who, place:"way through", currency:"gold", item:sold || t[0] || "curio", price:240};
}
/*META-END*/
