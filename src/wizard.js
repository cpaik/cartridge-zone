/* ---------- the cart wizard: describe a game, and the model on your GPU drafts the whole cart ----------
   The model is asked small questions, one at a time, each answered as a flat JSON object of short strings (the shape small
   models are most reliable at). draftToCart (src/meta.js) turns the answers into a real cart: it supplies every number and
   checks that each rule fires on its own example line. A failed step is skipped, never fatal. */
const WIZ = {busy:false, steps:[], note:""};
const wizSchema = keys => JSON.stringify({type:"object", properties:Object.fromEntries(keys.map(k => [k, {type:"string"}])), required:keys});
async function wizAsk(pitch, ask, keys, maxTokens = 320){
  const sys = `You help design a tiny conversation game. The game idea is: "${pitch}"\nAnswer with one JSON object and nothing else. Keep every value short and specific to this idea. Write in plain English.`;
  for (let attempt = 0; attempt < 2; attempt++){
    try {
      const r = await S.engine.chat.completions.create({messages:[{role:"system", content:sys}, {role:"user", content:ask}], temperature:attempt ? 0.9 : 0.6, max_tokens:maxTokens + attempt * 120, ...genExtra(liveModel()), response_format:{type:"json_object", schema:wizSchema(keys)}});
      addTokens(r.usage?.completion_tokens || 0, r.usage?.extra?.decode_tokens_per_s);
      const o = JSON.parse(stripThink(r.choices[0].message.content)); if (o && typeof o === "object") return o;
    } catch (e) { console.warn("wizard step failed", e); }
  }
  return null;
}
function wizSteps(engine){
  const s = [["concept", "Inventing the character"], ["voice", "Finding their voice"]];
  if (engine === "social") s.push(["likes", "Deciding what wins them over"], ["dislikes", "Deciding what puts them off"], ["endings", "Writing the endings"]);
  if (engine === "dice") s.push(["encounter", "Setting up the standoff"]);
  if (engine === "barter") s.push(["deal", "Stocking the stall"]);
  return s.map(([id, label]) => ({id, label, state:"todo"}));
}
function renderWiz(){
  $("#wizGo").disabled = WIZ.busy; $("#wizGo").textContent = WIZ.busy ? "Drafting…" : "Draft it";
  $("#wizOut").innerHTML = (WIZ.steps.length ? `<ul class="health wizsteps">${WIZ.steps.map(s => `<li class="${s.state === "fail" ? "h-warn" : s.state === "todo" || s.state === "run" ? "h-todo" : ""}"><span>${s.state === "done" ? "✓" : s.state === "fail" ? "!" : s.state === "run" ? "…" : ""}</span>${esc(s.label)}${s.state === "fail" ? " (skipped: the model's answer wasn't usable, so a default was used)" : ""}</li>`).join("")}</ul>` : "") + (WIZ.note ? `<p class="note">${WIZ.note}</p>` : "");
}
async function runWizard(){
  if (WIZ.busy) return;
  const pitch = $("#wizPitch").value.replace(/\s+/g, " ").replace(/["\\]/g, "'").trim().slice(0, 400);
  if (pitch.length < 8){ WIZ.note = "Describe the game in a sentence first: who the player meets, and what they're trying to do."; WIZ.steps = []; return renderWiz(); }
  if (!MOCK && !S.loaded){ WIZ.steps = []; WIZ.note = S.gpu ? `The wizard writes with the model on your GPU, so a runtime has to be running. <button type="button" class="go sm" data-wizstart>${isCached(DB.rt) ? "Start" : "Install"} ${esc(RT[DB.rt].model)}</button>` : "The wizard needs a model, and this browser can't run one. You can still start from a template below."; return renderWiz(); }
  if (S.busy){ WIZ.note = "The model is busy with a game. Try again when it finishes its line."; return renderWiz(); }
  const pick = $("#wizType").value, engine = pick === "auto" ? guessEngine(pitch) : pick;
  WIZ.busy = true; S.busy = true; WIZ.note = ""; WIZ.steps = wizSteps(engine); renderWiz();
  let d = {pitch, engine};
  const step = async (id, fn) => { const s = WIZ.steps.find(x => x.id === id); if (!s) return; s.state = "run"; renderWiz(); let ok = false; try { ok = await fn(); } catch (e) { console.warn(e); } s.state = ok ? "done" : "fail"; renderWiz(); };
  try {
    if (MOCK){ const m = mockDraft(pitch, engine); for (const s of WIZ.steps){ s.state = "run"; renderWiz(); await sleep(260); s.state = "done"; } d = {...m, pitch, engine}; }
    else {
      await step("concept", async () => { const o = await wizAsk(pitch, `Invent the one character the player talks to.\n- title: a catchy title for the game, under 8 words\n- character_name: only their name\n- pitch_line: one sentence that sells the game, addressed to the player as "you"\n- personality: two sentences that start with "You are", saying who they are, what they want and how they treat the player\n- opening_line: the first thing they say to the player, in their own voice`, ["title", "character_name", "pitch_line", "personality", "opening_line"], 300); if (!o) return false; Object.assign(d, {title:o.title, character:o.character_name, blurb:o.pitch_line, persona:o.personality, opening:o.opening_line}); return !!(o.character_name && o.personality); });
      const who = `The character is ${String(d.character || "the character").slice(0, 40)}. ${String(d.persona || "").slice(0, 400)}`;
      await step("voice", async () => { const o = await wizAsk(pitch, `${who}\nWrite three short, different things they might say out loud to the player. One sentence each, in their own voice, no narration.`, ["line1", "line2", "line3"], 200); if (!o) return false; d.voice = [o.line1, o.line2, o.line3]; return true; });
      const topics = (o, n) => Array.from({length:n}, (_, i) => ({topic:o[`topic${i + 1}`], phrases:o[`words${i + 1}`], example:o[`player_line${i + 1}`]})).filter(t => t.topic || t.phrases);
      const tk = n => Array.from({length:n}, (_, i) => [`topic${i + 1}`, `words${i + 1}`, `player_line${i + 1}`]).flat();
      await step("likes", async () => { const o = await wizAsk(pitch, `${who}\nThe player wins by talking about things this character loves. Name three such topics. For each one give:\n- topic: 2 to 4 words\n- words: five single words or short phrases a player would actually type when bringing it up, lowercase, separated by commas\n- player_line: one sentence a player might say about it, using at least one of those words`, tk(3), 420); if (!o) return false; d.likes = topics(o, 3); return d.likes.length > 0; });
      await step("dislikes", async () => { const o = await wizAsk(pitch, `${who}\nSome things put this character off. Name two topics or behaviours they can't stand. For each one give:\n- topic: 2 to 4 words\n- words: five single words or short phrases a player would actually type when doing it, lowercase, separated by commas\n- player_line: one sentence a player might say that does it, using at least one of those words`, tk(2), 320); if (!o) return false; d.dislikes = topics(o, 2); return d.dislikes.length > 0; });
      await step("endings", async () => { const o = await wizAsk(pitch, `${who}\nWrite the two endings, addressed to the player as "you".\n- win_title: 2 to 4 words\n- win_text: one sentence, what happens when the player wins them over\n- lose_title: 2 to 4 words\n- lose_text: one sentence, what happens when the player blows it`, ["win_title", "win_text", "lose_title", "lose_text"], 220); if (!o) return false; Object.assign(d, o); return true; });
      await step("encounter", async () => { const o = await wizAsk(pitch, `${who}\nThis character blocks the player's way and wants payment to let them pass.\n- place: what they guard, 1 or 2 words, like bridge or door\n- currency: what they want to be paid in, one word, plural, like gold or acorns`, ["place", "currency"], 80); if (!o) return false; Object.assign(d, {foe:d.character, place:o.place, currency:o.currency}); return true; });
      await step("deal", async () => { const o = await wizAsk(pitch, `${who}\nThis character is selling one special item and the player wants it.\n- item: the item, 1 to 3 words\n- currency: the money used here, one word, plural, like crowns\n- asking_price: a whole number between 100 and 900`, ["item", "currency", "asking_price"], 80); if (!o) return false; Object.assign(d, {item:o.item, currency:o.currency, price:parseInt(String(o.asking_price).replace(/\D/g, ""), 10)}); return true; });
    }
    const cart = draftToCart(d, engine);
    openEditor(cart);
    const failed = WIZ.steps.filter(s => s.state === "fail").length;
    WIZ.note = `Drafted <b>${esc(cart.title)}</b>${MOCK ? " from a script (demo mode has no model)" : ` with ${esc(liveModel()?.name || "the model")}`}. It's loaded in the editor below and isn't saved yet: read the health check, change anything, then press Test play.${failed ? ` ${failed} ${failed === 1 ? "step" : "steps"} fell back to defaults; a larger model drafts more reliably.` : ""}`;
    toast("Draft ready in the editor");
  } catch (e) { console.error(e); WIZ.note = "The draft didn't come together. Try again, or reword the idea."; }
  WIZ.busy = false; S.busy = false; renderWiz();
}
$("#wizForm").onsubmit = e => { e.preventDefault(); runWizard(); };
$("#wizOut").addEventListener("click", e => { if (e.target.dataset.wizstart != null){ loadRuntime(DB.rt); WIZ.note = "Starting the runtime. Press Draft it once it's running."; renderWiz(); } });
