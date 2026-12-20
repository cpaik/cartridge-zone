/*MODELS-START*/
/* The console's model shelf. Pure data and pure functions: no DOM, no network.
   Every id below is a prebuilt model in @mlc-ai/web-llm 0.2.89; gb is the GPU memory it needs ([f16, f32], from that package's own records).
   Carts name a tier (pocket, desk, tower), never a model, so the lineup can change without touching a single cart. */
const TIERS = {
  pocket:{name:"Pocket", judge:0, budget:"about 1 GB", who:"Phones, tablets and laptops with integrated graphics."},
  desk:{name:"Desk", judge:1, budget:"2 to 4 GB", who:"Laptops and desktops from the last few years."},
  tower:{name:"Tower", judge:1.5, budget:"5 to 8 GB", who:"Gaming PCs and recent Macs with 16 GB or more."}
};
const TIER_ORDER = ["pocket", "desk", "tower"];
/* Order inside a tier is the order of preference: the first one a device can run is that tier's default.
   think: the model reasons in <think> tags unless told not to; character lines never want that.
   classic: the lineup the built-in carts were first playtested on. Kept so nobody is forced to re-download. */
const MODELS = [
  {key:"lfm25-1b", tier:"pocket", name:"LFM2.5 1.2B", by:"Liquid AI", f16:"LFM2.5-1.2B-Instruct-q4f16_1-MLC", f32:"LFM2.5-1.2B-Instruct-q4f32_1-MLC", gb:[1.0, 1.2], note:"Liquid AI's on-device model. Fits the same memory as the original Pocket model."},
  {key:"qwen35-08b", tier:"pocket", name:"Qwen 3.5 0.8B", by:"Alibaba", f16:"Qwen3.5-0.8B-q4f16_1-MLC", f32:"Qwen3.5-0.8B-q4f32_1-MLC", gb:[1.6, 1.9], think:true, note:"The smallest Qwen 3.5. Needs more memory than the other Pocket models."},
  {key:"gemma3-1b", tier:"pocket", name:"Gemma 3 1B", by:"Google", f16:"gemma3-1b-it-q4f16_1-MLC", f32:null, gb:[0.7, 0], note:"The smallest download. Needs a GPU with half-precision support."},
  {key:"llama32-1b", tier:"pocket", name:"Llama 3.2 1B", by:"Meta", f16:"Llama-3.2-1B-Instruct-q4f16_1-MLC", f32:"Llama-3.2-1B-Instruct-q4f32_1-MLC", gb:[0.9, 1.1], classic:true, note:"The original Pocket model. Every built-in cart was playtested on it."},
  {key:"qwen25-15b", tier:"pocket", name:"Qwen 2.5 1.5B", by:"Alibaba", f16:"Qwen2.5-1.5B-Instruct-q4f16_1-MLC", f32:"Qwen2.5-1.5B-Instruct-q4f32_1-MLC", gb:[1.6, 1.9], judge:0.5, note:"A step up from 1B models that still fits most laptops. Its read of your line gets a half-weight say in the score."},
  {key:"lfm25-350m", tier:"pocket", name:"LFM2.5 350M", by:"Liquid AI", f16:"LFM2.5-350M-q4f16_1-MLC", f32:"LFM2.5-350M-q4f32_1-MLC", gb:[0.5, 0.6], note:"Featherweight, for devices that can't fit anything else. Expect rougher lines."},

  {key:"qwen35-2b", tier:"desk", name:"Qwen 3.5 2B", by:"Alibaba", f16:"Qwen3.5-2B-q4f16_1-MLC", f32:"Qwen3.5-2B-q4f32_1-MLC", gb:[2.2, 2.6], think:true, note:"Current-generation and the same size as the old Desk model."},
  {key:"gemma4-e2b", tier:"desk", name:"Gemma 4 E2B", by:"Google", f16:"gemma-4-E2B-it-q4f16_1-MLC", f32:"gemma-4-E2B-it-q4f32_1-MLC", gb:[3.4, 3.9], note:"Google's newest small model. Needs more memory than the other Desk models."},
  {key:"ministral3-3b", tier:"desk", name:"Ministral 3 3B", by:"Mistral", f16:"Ministral-3-3B-Instruct-2512-BF16-q4f16_1-MLC", f32:"Ministral-3-3B-Instruct-2512-BF16-q4f32_1-MLC", gb:[2.9, 3.5], note:"Mistral's 3B edge model."},
  {key:"qwen35-4b", tier:"desk", name:"Qwen 3.5 4B", by:"Alibaba", f16:"Qwen3.5-4B-q4f16_1-MLC", f32:"Qwen3.5-4B-q4f32_1-MLC", gb:[3.9, 4.7], think:true, note:"The largest model here that fits a 4 GB budget on most GPUs."},
  {key:"phi4-mini", tier:"desk", name:"Phi-4 mini", by:"Microsoft", f16:"Phi-4-mini-instruct-q4f16_1-MLC", f32:"Phi-4-mini-instruct-q4f32_1-MLC", gb:[3.4, 4.2], note:"Microsoft's small model."},
  {key:"hermes3-3b", tier:"desk", name:"Hermes 3 3B", by:"Nous Research", f16:"Hermes-3-Llama-3.2-3B-q4f16_1-MLC", f32:"Hermes-3-Llama-3.2-3B-q4f32_1-MLC", gb:[2.3, 3.0], classic:true, note:"The original Desk model, a roleplay fine-tune of Llama 3.2."},
  {key:"qwen25-3b", tier:"desk", name:"Qwen 2.5 3B", by:"Alibaba", f16:"Qwen2.5-3B-Instruct-q4f16_1-MLC", f32:"Qwen2.5-3B-Instruct-q4f32_1-MLC", gb:[2.5, 2.9], note:"Steady and literal. Good at following a stage direction to the letter."},

  {key:"qwen35-9b", tier:"tower", name:"Qwen 3.5 9B", by:"Alibaba", f16:"Qwen3.5-9B-q4f16_1-MLC", f32:"Qwen3.5-9B-q4f32_1-MLC", gb:[6.4, 7.5], think:true, note:"The largest current-generation model on the shelf."},
  {key:"qwen3-8b", tier:"tower", name:"Qwen 3 8B", by:"Alibaba", f16:"Qwen3-8B-q4f16_1-MLC", f32:"Qwen3-8B-q4f32_1-MLC", gb:[5.7, 6.9], think:true, note:"A little lighter than Qwen 3.5 9B."},
  {key:"hermes3-8b", tier:"tower", name:"Hermes 3 8B", by:"Nous Research", f16:"Hermes-3-Llama-3.1-8B-q4f16_1-MLC", f32:"Hermes-3-Llama-3.1-8B-q4f32_1-MLC", gb:[4.9, 5.8], note:"A roleplay fine-tune of Llama 3.1."},
  {key:"llama31-8b", tier:"tower", name:"Llama 3.1 8B", by:"Meta", f16:"Llama-3.1-8B-Instruct-q4f16_1-MLC", f32:"Llama-3.1-8B-Instruct-q4f32_1-MLC", gb:[5.0, 6.1], classic:true, note:"The original Tower model."}
];
const modelByKey = key => MODELS.find(m => m.key === key) || null;
const modelsIn = tier => MODELS.filter(m => m.tier === tier);
/* Which build of a model this GPU can run: half-precision when the adapter has shader-f16, otherwise the f32 build if one exists. */
const buildOf = (m, f16) => f16 ? m.f16 : m.f32;
const modelGb = (m, f16) => m.gb[f16 || !m.f32 ? 0 : 1];
const runsHere = (m, f16) => !m.gone && !!buildOf(m, f16);   // m.gone: the loaded WebLLM build no longer ships it
/* The model a tier uses: the player's pick if this device can run it; otherwise a classic that's already installed
   (returning players aren't made to download again); otherwise the first model in the tier this device can run. */
function chooseModel(tier, o = {}){
  const f16 = o.f16 !== false, list = modelsIn(tier).filter(m => runsHere(m, f16));
  const picked = list.find(m => m.key === o.picked?.[tier]); if (picked) return picked;
  const cached = o.cached || {};
  if (list.length && !cached[list[0].key]){ const have = list.find(m => cached[m.key]); if (have) return have; }
  return list[0] || modelsIn(tier)[0];
}
/* A cautious guess at the right tier. Browsers hide how much GPU memory there is, so this leans small. */
function recommendTier(d = {}){
  if (d.mobile || (d.memory || 4) < 8) return "pocket";
  return "desk";
}

/* Reasoning models wrap their scratch work in <think>…</think>. Players and games only ever get what comes after it. */
function stripThink(s){
  s = String(s ?? "").replace(/<think>[\s\S]*?<\/think>\s*/gi, "");
  const open = s.search(/<think>/i); if (open >= 0) s = s.slice(0, open);
  return s.replace(/^\s*<\/think>\s*/i, "");
}
/* The same thing for a stream: feed it deltas, get back only the text that's safe to show. */
function thinkFilter(){
  let buf = "", inside = false, started = false;
  const TAGS = ["<think>", "</think>"];
  const heldTail = s => { for (let n = Math.min(s.length, 8); n > 0; n--){ const t = s.slice(-n).toLowerCase(); if (TAGS.some(x => x.startsWith(t))) return n; } return 0; };
  return {
    push(delta){
      buf += delta; let out = "";
      while (buf){
        if (inside){ const i = buf.toLowerCase().indexOf("</think>"); if (i < 0){ buf = buf.slice(-8); break; } buf = buf.slice(i + 8); inside = false; started = false; continue; }
        const i = buf.toLowerCase().indexOf("<think>");
        if (i >= 0){ out += buf.slice(0, i); buf = buf.slice(i + 7); inside = true; continue; }
        const j = buf.toLowerCase().indexOf("</think>");
        if (j >= 0 && !started){ buf = buf.slice(j + 8); continue; }   // a stray closer before any text: the opener was prefilled
        const keep = heldTail(buf); out += buf.slice(0, buf.length - keep); buf = buf.slice(buf.length - keep); break;
      }
      if (!started) out = out.replace(/^\s+/, ""); if (out) started = true;
      return out;
    },
    end(){ const rest = inside ? "" : buf; buf = ""; return rest; }
  };
}
/* Extra request fields a model needs. For reasoning models: answer directly, no scratch work. */
const genExtra = m => m && m.think ? {extra_body:{enable_thinking:false}} : {};

/* How much an uploaded game may send and ask for in one call, by what is answering it.
   A model inside the browser has a small window. A model in the desktop app has the window the app started it with (ctx, in
   tokens), so a Studio model gets room for a game that keeps a whole case file or a season of history in its prompt. */
function gameBudget(ctx){
  ctx = +ctx || 0;
  if (ctx < 8192) return {chars:14000, sys:8000, out:1024, msgs:48};
  const out = ctx >= 16384 ? 4096 : 2048, chars = Math.floor((Math.min(ctx, 65536) - out - 600) * 3.2);
  return {chars, sys:Math.floor(chars * 0.7), out, msgs:120};
}

/* Audition: a fixed set of turns that shows how a model handles the job these games give it. Scored by code, not by eye. */
function auditionScore(rows){
  const n = rows.length || 1, usable = rows.filter(r => r.line && r.line.length >= 2 && !r.fallback).length;
  const leaks = rows.filter(r => /<think>\s*\S/i.test((r.raw || "").replace(/<think>\s*<\/think>/gi, ""))).length, tps = rows.map(r => r.tps).filter(Boolean);
  const words = rows.filter(r => r.line).map(r => r.line.split(/\s+/).length);
  const flags = rows.filter(r => /\b(as an ai|language model|i cannot|i can't assist)\b/i.test(r.line || "")).length;
  const numLeak = rows.filter(r => r.noNumbers && /\d/.test(r.raw || "")).length;
  return {turns:rows.length, usable:Math.round(usable / n * 100), thinkLeaks:leaks, brokeCharacter:flags, numberSlips:numLeak,
    avgWords:words.length ? Math.round(words.reduce((a, b) => a + b, 0) / words.length) : 0, tps:tps.length ? Math.round(tps.reduce((a, b) => a + b, 0) / tps.length) : 0,
    grade:usable / n >= 0.95 && !flags ? "A" : usable / n >= 0.85 ? "B" : usable / n >= 0.7 ? "C" : "D"};
}
/*MODELS-END*/
