// Pure-logic checks for the model shelf and the platform rules. Run: node test/platform.js
const fs = require('fs');
const src = f => fs.readFileSync(__dirname + '/../src/' + f, 'utf8');
const X = new Function(src('rules.js') + src('carts.js') + src('format.js') + src('models.js') + src('meta.js') + `; return {MODELS, TIERS, TIER_ORDER, modelsIn, chooseModel, buildOf, modelGb, runsHere, recommendTier, stripThink, thinkFilter, genExtra, auditionScore, gameBudget, GAME_RUNTIMES, RUNTIME_IDS,
  dayKey, dayNumOf, dailyFor, applyDailyMod, DAILY_MODS, streakStep, streakAlive, streakBonus, coinsFor, challengeVerdict, draftToCart, mockDraft, cleanPhrases, simTalk, guessEngine,
  validateCart, compileCart, scoreSocial, sanitizeV3, BUILTIN:BUILTIN_V3.map(compileCart), BUILTIN_SRC:BUILTIN_V3, phrasesRe};`)();
let fails = 0; const ok = (cond, name) => { if (!cond){ fails++; console.log('FAIL', name); } else console.log('ok  ', name); };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name + (JSON.stringify(a) === JSON.stringify(b) ? '' : `  got ${JSON.stringify(a)} want ${JSON.stringify(b)}`));

// ---- model shelf
const catalog = fs.existsSync(__dirname + '/webllm-0.2.89-models.json') ? JSON.parse(fs.readFileSync(__dirname + '/webllm-0.2.89-models.json', 'utf8')) : null;
ok(new Set(X.MODELS.map(m => m.key)).size === X.MODELS.length, 'model keys are unique');
ok(X.MODELS.every(m => X.TIERS[m.tier] && m.f16 && m.gb.length === 2 && m.name && m.by && m.note), 'every model has a tier, an f16 build, sizes and a note');
ok(X.TIER_ORDER.every(t => X.modelsIn(t).some(m => m.classic) && X.modelsIn(t).some(m => !m.classic)), 'every tier has a current model and a classic');
if (catalog){
  const ids = new Set(catalog.map(m => m.id));
  ok(X.MODELS.every(m => ids.has(m.f16) && (!m.f32 || ids.has(m.f32))), 'every build id exists in the WebLLM 0.2.89 catalog');
  const mb = Object.fromEntries(catalog.map(m => [m.id, m.vram]));
  ok(X.MODELS.every(m => Math.abs(mb[m.f16] / 1000 - m.gb[0]) < 0.06 && (!m.f32 || Math.abs(mb[m.f32] / 1000 - m.gb[1]) < 0.06)), "listed sizes match the catalog (MB / 1000, to one decimal)");
  const f16only = new Set(catalog.filter(m => m.f16).map(m => m.id));
  ok(X.MODELS.every(m => !m.f32 || !f16only.has(m.f32)), 'no f32 build needs shader-f16');
} else console.log('skip catalog checks (test/webllm-0.2.89-models.json missing)');
eq(X.chooseModel('pocket', {}).key, 'lfm25-1b', 'pocket default');
eq(X.chooseModel('desk', {}).key, 'qwen35-2b', 'desk default');
eq(X.chooseModel('tower', {}).key, 'qwen35-9b', 'tower default');
eq(X.chooseModel('pocket', {cached:{'llama32-1b':true}}).key, 'llama32-1b', 'an installed classic is kept until the player upgrades');
eq(X.chooseModel('pocket', {cached:{'llama32-1b':true, 'lfm25-1b':true}}).key, 'lfm25-1b', 'the default wins once it is installed too');
eq(X.chooseModel('pocket', {cached:{'llama32-1b':true}, picked:{pocket:'qwen35-08b'}}).key, 'qwen35-08b', 'the player\'s pick beats everything');
eq(X.chooseModel('pocket', {f16:false, picked:{pocket:'gemma3-1b'}}).key, 'lfm25-1b', 'a pick this GPU cannot run falls back');
eq(X.buildOf(X.chooseModel('pocket', {f16:false}), false), 'LFM2.5-1.2B-Instruct-q4f32_1-MLC', 'f32 build on GPUs without shader-f16');
eq([X.recommendTier({mobile:true, memory:8}), X.recommendTier({memory:4}), X.recommendTier({memory:8})], ['pocket', 'pocket', 'desk'], 'tier recommendation leans small');
eq(X.genExtra(X.MODELS.find(m => m.key === 'qwen35-2b')), {extra_body:{enable_thinking:false}}, 'reasoning models are told not to think');
eq(X.genExtra(X.MODELS.find(m => m.key === 'llama32-1b')), {}, 'other models get no extra fields');

// ---- reasoning text never reaches players
eq(X.stripThink('<think>\n\n</think>\n\nHello there.'), 'Hello there.', 'strip an empty think block');
eq(X.stripThink('<think>She seems nice. I should'), '', 'an unfinished think block shows nothing');
eq(X.stripThink('</think>\n\nHi.'), 'Hi.', 'strip a stray closer');
eq(X.stripThink('Plain line.'), 'Plain line.', 'plain text is untouched');
eq(X.stripThink('{"rating":"good"}'), '{"rating":"good"}', 'JSON is untouched');
const run = (chunks) => { const f = X.thinkFilter(); let o = ''; for (const c of chunks) o += f.push(c); return o + f.end(); };
eq(run(['<think>\n\n</think>\n\n', 'Hello', ' there.']), 'Hello there.', 'stream: prefilled empty block');
eq(run(['<th', 'ink>plan', 'ning...</thi', 'nk>\n\nHi', ' you.']), 'Hi you.', 'stream: tags split across chunks');
eq(run(['Hello ', 'a < b', ' and <b>bold</b>']), 'Hello a < b and <b>bold</b>', 'stream: other angle brackets pass through');
eq(run(['</think>', '\n\nHey.']), 'Hey.', 'stream: stray closer at the start');
eq(run(['Hi <think>secret</think>there']), 'Hi there', 'stream: block in the middle');
eq(run(['<think>never closes']), '', 'stream: unclosed block shows nothing');
for (let i = 0; i < 300; i++){ const text = '<think>abc</think>\n\nThe quick brown fox <3 jumps.'; const cuts = []; let p = 0; while (p < text.length){ const n = 1 + Math.floor(Math.random() * 6); cuts.push(text.slice(p, p + n)); p += n; } if (run(cuts) !== 'The quick brown fox <3 jumps.'){ ok(false, 'stream: random chunking ' + JSON.stringify(cuts)); break; } if (i === 299) ok(true, 'stream: 300 random chunkings agree'); }
eq(X.auditionScore([{line:'Hi there friend.', raw:'Hi there friend.', tps:40}, {line:'', raw:'<think>x', fallback:true}]).usable, 50, 'audition counts usable lines');
eq(X.auditionScore([{line:'Hi.', raw:'<think>\n\n</think>\n\nHi.'}, {line:'Yo.', raw:'<think>she is rude</think>Yo.'}]).thinkLeaks, 1, 'an empty prefilled think block is not counted as reasoning');

// ---- daily challenge
const ids = X.BUILTIN.map(c => c.id);
eq(X.dailyFor('2026-12-03', ids), X.dailyFor('2026-12-03', [...ids].reverse()), 'the daily pick does not depend on list order');
const seen = new Set(), mods = new Set(); for (let d = 1; d <= 28; d++){ const p = X.dailyFor('2026-12-' + String(d).padStart(2, '0'), ids); seen.add(p.id); mods.add(p.mod); }
ok(seen.size === ids.length && mods.size === X.DAILY_MODS.length, 'four weeks of dailies cover every cart and every twist');
for (const c of X.BUILTIN){
  const s = X.applyDailyMod(c, 'sprint'), k = X.applyDailyMod(c, 'cold'), b = X.applyDailyMod(c, 'blind');
  ok(s.turns === Math.max(3, c.turns - 2) && c.turns === X.BUILTIN.find(x => x.id === c.id).turns, c.id + ': sprint trims turns without touching the cart');
  const m = k.stats[0], m0 = c.stats[0];
  ok(c.engine === 'barter' ? k.stats[1].start < c.stats[1].start : m.bad ? m.start > m0.start : m.start < m0.start, c.id + ': cold open starts worse');
  ok(m.loseBelow == null || m.start > m.loseBelow, c.id + ': cold open never starts on a lose point');
  ok(b.noHints && !b.sugg.length && c.sugg.length > 0, c.id + ': blind removes hints and suggestions from the copy only');
}

// ---- streaks and coins
let st = X.streakStep(null, '2026-12-01'); eq([st.n, st.bumped], [1, true], 'first day starts a streak');
st = X.streakStep(st, '2026-12-01'); eq([st.n, st.bumped], [1, false], 'same day does not bump');
st = X.streakStep(st, '2026-12-02'); st = X.streakStep(st, '2026-12-03'); eq([st.n, st.best], [3, 3], 'consecutive days count up');
st = X.streakStep(st, '2026-12-05'); eq([st.n, st.best], [1, 3], 'a missed day resets, best is kept');
st = X.streakStep({last:'2026-12-31', n:4, best:4}, '2027-01-01'); eq(st.n, 5, 'streaks cross a new year');
eq([X.streakAlive({last:'2026-12-02'}, '2026-12-03'), X.streakAlive({last:'2026-12-01'}, '2026-12-03')], [true, false], 'a streak is alive until a day is missed');
eq(X.coinsFor({won:true, firstClear:true, medalPoints:35, daily:true, streak:3, beatChallenge:true}).total, 5 + 10 + 15 + 35 + 40 + 15 + 15, 'coins add up');
eq(X.coinsFor({}).total, 5, 'a loss still pays for playing');
eq(X.streakBonus(40), 50, 'streak bonus is capped');
eq([X.challengeVerdict(10, 5), X.challengeVerdict(5, 5), X.challengeVerdict(1, 5)], ['beat', 'tied', 'short'], 'challenge verdicts');

// ---- cart wizard: whatever the model returns, the result is a valid cart
const drafts = [
  {}, null, {title:'x'}, {engine:'dice'}, {engine:'barter', price:'lots'}, {engine:'social', likes:'not an array', dislikes:[null, 5, {}]},
  {title:'The Lighthouse', character:'Maren', persona:'A keeper who has not spoken to anyone in a year.', voice:['Storm\'s coming.', 'Mind the stairs.'], opening:'You\'re not the supply boat.',
    likes:[{topic:'Storms and weather', phrases:['storm', 'thunder', 'lightning', 'the weather'], example:'I love watching a storm roll in.', reaction:'You love storms. Light up.'}, {topic:'The lamp', phrases:['the', 'a'], example:'How does the great lamp work?'}],
    dislikes:[{topic:'The mainland', phrases:['city', 'mainland', 'traffic'], example:'Don\'t you miss the city?', reaction:'they get annoyed'}], win_title:'Kept the light', win_text:'She hands you the spare key.'},
  X.mockDraft('a grumpy lighthouse keeper who loves storms', 'social'), X.mockDraft('', 'dice'), X.mockDraft('haggle with the owl who sells clocks', 'barter'),
  {engine:'social', title:'<script>alert(1)</script>'.repeat(20), character:'x'.repeat(500), likes:Array(50).fill({topic:'a', phrases:Array(200).fill('zzzzzz')})}
];
drafts.forEach((d, i) => { let v; try { v = X.validateCart(X.draftToCart(d, i % 3 === 0 ? 'social' : undefined)); } catch (e) { v = {errors:['threw ' + e.message]}; } ok(v.errors.length === 0, `wizard draft ${i} becomes a valid cart${v.errors.length ? ': ' + v.errors.join('; ') : ''}`); });
const lh = X.draftToCart(drafts[6]), lhc = X.compileCart(lh);
ok(lh.persona.startsWith('You are Maren.'), 'persona is rewritten into second person');
ok(lh.rules.every(r => !r.phrases.includes('the') && !r.phrases.includes('a')), 'stopword phrases are dropped');
ok(lh.examples.good.every(l => X.scoreSocial(lhc, l, {}).hits.length > 0), 'every like rule fires on its own example line');
ok(lh.examples.bad.every(l => (X.scoreSocial(lhc, l, {}).deltas[lhc.stats[0].key] || 0) < 0), 'every dislike example costs the player');
ok(lh.rules[2].react.startsWith('You dislike'), 'a reaction not written to the character is replaced');
ok(lh.sugg.length >= 3 && lh.endings.win.title === 'Kept the light', 'suggested lines and endings carry over');
for (const [name, d] of [['a full draft', drafts[6]], ['the scripted demo draft', drafts[7]]]){
  const c = X.draftToCart(d), sharp = X.simTalk(c, true), careless = X.simTalk(c, false);
  ok(sharp.won && sharp.turns >= 3 && sharp.turns <= c.turns - 2, `${name}: a sharp player wins in ${sharp.turns} of ${c.turns} turns`);
  ok(!careless.won && careless.turns >= 2, `${name}: a careless player loses, in ${careless.turns} turns`);
}
for (const c of X.BUILTIN_SRC.filter(c => c.engine === 'social')) ok(X.simTalk(c, true).won && !X.simTalk(c, false).won, c.id + ': the same simulation agrees the built-in cart can be won and lost');
eq([X.guessEngine('Haggle with an owl who sells clocks'), X.guessEngine('Get past the troll guarding the bridge'), X.guessEngine('A shy barista on a first date')], ['barter', 'dice', 'social'], 'the wizard guesses a game type from the pitch');
eq(X.mockDraft('Haggle with an owl who sells clocks in a midnight market.', 'barter').item, 'clocks', 'the scripted draft finds the item for sale');
const clash = X.draftToCart({character:'Maren', likes:[{topic:'Storms', phrases:['storm', 'thunder']}], dislikes:[{topic:'Bad weather', phrases:['storm', 'thunder']}, {topic:'Noise', phrases:['thunder', 'shouting']}]});
eq(clash.rules.map(r => r.phrases.join('/')), ['storm/thunder', 'shouting'], 'a phrase is never both liked and disliked');
const bz = X.draftToCart({engine:'barter', item:'brass owl', price:900});
ok(bz.barter.budget >= bz.barter.floor && bz.barter.floor < bz.barter.price, 'a drafted haggle is winnable');
eq(X.cleanPhrases(['Storm!', 'the', 'a very long phrase with far too many words in it', 'astronom*', 'storm']), ['storm', 'astronom*'], 'phrase cleaning');

// what an uploaded game may send in one call grows with the model answering it
eq(X.gameBudget(0), {chars:14000, sys:8000, out:1024, msgs:48}, 'in-browser models keep the small budget');
eq(X.gameBudget(4096), X.gameBudget(0), 'so does anything under 8k of context');
ok(X.gameBudget(8192).out === 2048 && X.gameBudget(8192).chars > 14000, 'an 8k desktop model gets more room');
{ const b = X.gameBudget(16384); ok(b.out === 4096 && b.chars / 3.2 + b.out + 600 <= 16384 && b.sys < b.chars, 'a Studio model: 4k of reply, and prompt plus reply still fit its window'); }
ok(X.gameBudget(1e9).chars === X.gameBudget(65536).chars, 'the budget is capped however large a window is claimed');
eq(X.GAME_RUNTIMES, ['pocket', 'desk', 'tower', 'studio'], 'games can ask for Studio'); eq(X.RUNTIME_IDS, ['pocket', 'desk', 'tower'], 'carts stay with the in-browser tiers');

console.log(fails ? `\n${fails} FAILED` : '\nall passed'); process.exit(fails ? 1 : 0);
