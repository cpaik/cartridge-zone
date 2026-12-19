/* Models the desktop app can download and run natively (GGUF files, run by llama.cpp's llama-server).
   Only the Hugging Face repo is named here. The file is chosen when the player presses Install, from the repo's own
   file list, by `pick` (default: the Q4_K_M quantization). `gb` is the approximate download, shown before that.
   Tiers match the web app's (pocket, desk, tower) plus "studio": models too large for a browser tab. */
export const TIERS = {
  pocket: {name: "Pocket", budget: "about 1 GB"},
  desk: {name: "Desk", budget: "2 to 4 GB"},
  tower: {name: "Tower", budget: "5 to 8 GB"},
  studio: {name: "Studio", budget: "16 GB or more"}
};
export const TIER_ORDER = ["pocket", "desk", "tower", "studio"];

export const CATALOG = [
  {key: "lfm25-1b", tier: "pocket", name: "LFM2.5 1.2B", by: "Liquid AI", repo: "LiquidAI/LFM2.5-1.2B-Instruct-GGUF", gb: 0.8, note: "Fast on anything, including laptops with no separate GPU."},
  {key: "llama32-1b", tier: "pocket", name: "Llama 3.2 1B", by: "Meta", repo: "bartowski/Llama-3.2-1B-Instruct-GGUF", gb: 0.8, note: "The original Pocket model."},
  {key: "qwen35-2b", tier: "desk", name: "Qwen 3.5 2B", by: "Alibaba", repo: "unsloth/Qwen3.5-2B-GGUF", gb: 1.5, think: true, note: "The Desk default in the browser, here without the browser's memory limits."},
  {key: "gemma4-e2b", tier: "desk", name: "Gemma 4 E2B", by: "Google", repo: "unsloth/gemma-4-E2B-it-GGUF", gb: 3.1, note: "Google's small model."},
  {key: "hermes3-3b", tier: "desk", name: "Hermes 3 3B", by: "Nous Research", repo: "NousResearch/Hermes-3-Llama-3.2-3B-GGUF", gb: 2.0, note: "The original Desk model, a roleplay fine-tune."},
  {key: "qwen35-9b", tier: "tower", name: "Qwen 3.5 9B", by: "Alibaba", repo: "unsloth/Qwen3.5-9B-GGUF", gb: 5.7, think: true, note: "The Tower default."},
  {key: "hermes3-8b", tier: "tower", name: "Hermes 3 8B", by: "Nous Research", repo: "NousResearch/Hermes-3-Llama-3.1-8B-GGUF", gb: 4.9, note: "A roleplay fine-tune of Llama 3.1."},
  {key: "glimmer-30b", tier: "studio", name: "Muse Glimmer 30B", by: "Meta", repo: "bartowski/Muse-Glimmer-30B-GGUF", gb: 17.3, think: true, ctx: 16384,
    note: "Meta's open 30B model. Needs a GPU or Mac with roughly 24 GB free. Strong enough to draft whole carts and judge meaning, not just voice a line."}
];

/* A guess at the tier of a model we know only by name (one reported by Ollama or LM Studio, or added by hand). */
export function tierForName(name){
  const m = /(\d+(?:\.\d+)?)\s*b\b/i.exec(String(name || "").replace(/q\d+[_a-z0-9]*/gi, ""));
  const b = m ? +m[1] : 0;
  return !b ? "desk" : b < 2 ? "pocket" : b < 6 ? "desk" : b < 20 ? "tower" : "studio";
}
