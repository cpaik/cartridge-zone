const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const src = f => fs.readFileSync(path.join(root, "src", f), "utf8");

const R = new Function(
  src("rules.js") + src("carts.js") + src("format.js") +
  "; return {scoreSocial, resolveDice, resolveBarter, classifyAction, compileCart, sanitizeV3, validateCart, BUILTIN_V3, TEMPLATES};"
)();

let passed = 0;
function test(name, fn){
  fn();
  passed++;
  console.log("  ✓", name);
}

console.log("Running Igloo unit tests...");

// 1. Story flags & reactive beats
test("social story flags gate follow-up rules and emit beats/notes", () => {
  const c = R.compileCart(R.sanitizeV3(R.TEMPLATES.mystery));
  const mem = {};
  // Press the motive requires will_clue -> should NOT fire yet
  const r1 = R.scoreSocial(c, "Were you afraid to lose your home?", mem);
  assert.ok(!r1.hits.some(h => h.includes("Press the motive")), "locked rule must not fire before flag is set");
  // Trigger Clue: the will -> sets will_clue and emits beat + note
  const r2 = R.scoreSocial(c, "Tell me about the will.", mem);
  assert.deepEqual(r2.unlockedFlags, ["will_clue"]);
  assert.equal(r2.beats.length, 1);
  assert.ok(r2.beats[0].beat.length > 0);
  assert.ok(r2.beats[0].note.length > 0);
  // Now Press the motive IS unlocked and fires
  const r3 = R.scoreSocial(c, "You didn't want to lose your home.", mem);
  assert.ok(r3.hits.some(h => h.includes("Press the motive")), "unlocked rule should fire once flag is set");
  assert.deepEqual(r3.unlockedFlags, ["motive_exposed"]);
});

// 2. Semantic fallback rule matching
test("scoreSocial applies semanticRule fallback only when no custom rule matched", () => {
  const c = R.compileCart(R.sanitizeV3(R.BUILTIN_V3[0])); // meridian
  const mem = {};
  const r1 = R.scoreSocial(c, "I really enjoy gazing into the night heavens", mem, {semanticRule: "Astronomy"});
  assert.ok(r1.hits.some(h => h.includes("Astronomy ~")), "semantic fallback rule should fire with ~ marker");
  assert.ok((r1.deltas.AFFECTION || 0) > 0);
});

// 3. Barter persistent trade items
test("barter keeps counting an offered trade item on revised offers", () => {
  const baz = R.compileCart(R.BUILTIN_V3.find(x => x.id === "bazaar"));
  const st = {PRICE: 240, PATIENCE: 100, _trades: []};
  const r1 = R.resolveBarter(st, "I'll give you 70 and my brass compass.", baz.barter);
  assert.equal(r1.item, "compass");
  assert.equal(r1.tradeVal, 20);
  assert.equal(r1.deal, null);
  const r2 = R.resolveBarter(st, "Okay, 80 and the compass.", baz.barter);
  assert.equal(r2.item, "compass");
  assert.equal(r2.tradeVal, 20, "compass should still count toward revised offer");
  const r3 = R.resolveBarter(st, "90 and my compass.", baz.barter);
  assert.equal(r3.item, "compass");
  assert.equal(r3.tradeVal, 20);
  const r4 = R.resolveBarter(st, "Final offer, 90 and my compass.", baz.barter);
  assert.ok(r4.deal, "revised offer with compass should seal the deal");
  assert.equal(r4.deal.crowns, 90);
  assert.equal(r4.deal.item, "compass");
});

// 4. Custom dice actions
test("dice custom actions classify, roll, and apply effects", () => {
  const dung = R.compileCart(R.sanitizeV3(R.TEMPLATES.dungeon));
  const st = {HP: 14, FOE: 20, TOLL: 8, GOLD: 5, _grumpy: 0, _searches: 0, _spotted: 0};
  const cls = R.classifyAction("I offer to cook some hot soup for Mossgut", st, dung.dice);
  assert.equal(cls.kind, "custom");
  assert.equal(cls.action.name, "Offer soup");
  const res = R.resolveDice(st, "I offer to cook some hot soup for Mossgut", () => 0.9, dung.dice);
  assert.equal(res.kind, "custom");
  assert.equal(res.rolls.length, 1);
  assert.equal(res.rolls[0].ok, true);
  assert.ok(st.TOLL < 8, "successful Offer soup should lower the toll");
});

// 5. Format sanitization preserves examples, flags, customActions, and flag medals
test("sanitizeV3 preserves v4 fields and calibration examples", () => {
  const clean = R.sanitizeV3({
    v: 3, title: "Test", genre: "mystery", engine: "social", character: "Bea", persona: "You are Bea.",
    meters: [{id: "m1", label: "Trust", start: 20, win: 80}],
    rules: [{name: "Secret", phrases: ["locket"], effects: {m1: 10}, requires: "intro_done", sets: "secret_out", beat: "Bea gasps.", note: "She knows you found the locket."}],
    medals: [{id: "got-it", name: "Sleuth", desc: "Find the secret.", points: 25, when: {type: "flag", value: "secret_out"}}],
    examples: {good: ["You can trust me."], bad: ["Shut up."], neutral: ["Okay."]}
  });
  assert.equal(clean.rules[0].requires, "intro_done");
  assert.equal(clean.rules[0].sets, "secret_out");
  assert.equal(clean.rules[0].beat, "Bea gasps.");
  assert.equal(clean.rules[0].note, "She knows you found the locket.");
  assert.equal(clean.medals[0].when.type, "flag");
  assert.deepEqual(clean.examples.good, ["You can trust me."]);
});

// 6. Dynamic cleanVoice strips custom character attribution
test("cleanVoice strips arbitrary community character prefixes dynamically", () => {
  const appSrc = src("app.js");
  const fn = new Function(
    src("rules.js") + src("models.js") +   // cleanVoice strips reasoning text with stripThink from models.js
    appSrc.slice(appSrc.indexOf("const wset ="), appSrc.indexOf("function voiceSystem")) +
    "; return {cleanVoice};"
  )();
  const customCart = {character: "Rafe", voice: [], style: {length: "short"}, noNumbers: false};
  assert.equal(fn.cleanVoice('Rafe sighs and says: "Just order a black coffee."', customCart, true, ""), "Just order a black coffee.");
  assert.equal(fn.cleanVoice('**Rafe**: Fine, one latte coming up.', customCart, true, ""), "Fine, one latte coming up.");
  assert.equal(fn.cleanVoice('<think>\nHe ordered badly. Be dry.\n</think>\n\nRafe: Fine, one latte coming up.', customCart, true, ""), "Fine, one latte coming up.");
});

test("a cart can't carry markup into the page", () => {
  const evil = R.sanitizeV3({v: 3, title: "<img src=x onerror=alert(1)>", character: "<b>Bo</b>", persona: "p <script>x</script>", engine: "social",
    moods: ["<svg onload=e=eval>", "<svg onload=e(name)>", "c", "d", "e"], meters: [{label: "<i>Trust</i>"}], medals: [{name: "<u>M</u>", desc: "<a href=x>"}]});
  const all = JSON.stringify(evil, (k, v) => k === "op" ? undefined : v);   // "op" is one of two fixed comparison signs, never cart text
  assert.ok(!/[<>]/.test(all), "no angle bracket survives in any field: " + all.slice(0, 200));
  assert.equal(evil.moods.length, 5);
  const barter = R.sanitizeV3({v: 3, title: "t", persona: "p", engine: "barter", barter: {cur: "<svg onload=x>", item: "<b>"}});
  assert.ok(!/[<>]/.test(JSON.stringify(barter)));
  // and the two places that once printed cart text unescaped now escape it
  const app = src("app.js");
  assert.ok(app.includes("${esc(c.barter.cur)}") && app.includes("${esc(moodOf(c, v))}"));
});

// 7. Hardened gameDoc CSP & shim injection
test("gameDoc injects strict CSP and SHIM before comments or early scripts", () => {
  const arcadeSrc = src("arcade.js");
  const chunk = arcadeSrc.slice(0, arcadeSrc.indexOf("/* ---------- storage:"));
  const fn = new Function(chunk + "; return {gameDoc, gameUsesCdn, GAME_CSP_STRICT, GAME_CSP_CDN};")();
  // Tricky HTML with commented <head> and pre-<head> <script>
  const tricky = '<!DOCTYPE html><!-- <head> --><script>window.stolen = window.fetch;</script><head><title>x</title></head><body>hi</body>';
  const doc = fn.gameDoc(tricky);
  const cspIdx = doc.indexOf("Content-Security-Policy");
  const shimIdx = doc.indexOf("Object.defineProperty(window, name");
  const attackerIdx = doc.indexOf("window.stolen");
  assert.ok(cspIdx > 0 && cspIdx < attackerIdx, "CSP must appear before attacker script");
  assert.ok(shimIdx > 0 && shimIdx < attackerIdx, "SHIM must appear before attacker script");
  assert.ok(doc.includes(fn.GAME_CSP_STRICT), "offline game should get strict CSP");
  // The policy is always at the very start, in a head of our own. A game can't steer it somewhere browsers ignore it:
  // "<header>" was once mistaken for "<head>", which put the policy in the body.
  for (const sneaky of ['<header>hi</header><script>fetch("http://192.168.1.1/")</script>', 'text first <head></head><script>x()</script>', '<HEADER class=a><script>x()</script>', '<html><body><script>x()</script>']){
    const d = fn.gameDoc(sneaky);
    assert.ok(d.startsWith('<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + fn.GAME_CSP_STRICT + '"><script>'), "policy first: " + sneaky);
    assert.ok(d.indexOf("</head>") < d.indexOf(sneaky.slice(0, 12)), "the game's markup comes after our head: " + sneaky);
  }
  assert.match(fn.GAME_CSP_STRICT, /connect-src 'none'/); assert.match(fn.GAME_CSP_STRICT, /frame-src 'none'/); assert.match(fn.GAME_CSP_STRICT, /form-action 'none'/);
  // CDN-using HTML gets CDN CSP
  const cdnHtml = '<!DOCTYPE html><html><head><script type="module">import OpenAI from "https://esm.sh/openai";</script></head></html>';
  assert.equal(fn.gameUsesCdn(cdnHtml), true);
  assert.ok(fn.gameDoc(cdnHtml).includes(fn.GAME_CSP_CDN), "CDN game should get CDN CSP");
});

console.log(`All ${passed} unit tests passed.`);
