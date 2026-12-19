/* What this computer can run. The engine itself reports the GPUs it can use (`llama-server --list-devices`);
   memory and processor come from the operating system. From that: which model to fetch first. */
import os from "node:os";
import {spawn} from "node:child_process";

/* "  Vulkan0: NVIDIA GeForce RTX 4070 (12282 MiB, 11000 MiB free)" */
export function parseDevices(text){
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)){
    const m = /^\s+(\S+):\s+(.*)\s+\((\d+) MiB, (\d+) MiB free\)\s*$/.exec(line);
    if (m && +m[3] > 0) out.push({id: m[1], name: m[2].trim().slice(0, 80), mb: +m[3], freeMb: +m[4]});   // a backend with no memory of its own (BLAS: Accelerate) is not a GPU
  }
  return out;
}
const listDevices = (bin, env, timeout) => new Promise(res => {
  let out = "", done = false; const end = v => { if (!done){ done = true; res(v); } };
  let c; try { c = spawn(bin, ["--list-devices"], {stdio: ["ignore", "pipe", "ignore"], env}); } catch { return end(null); }
  const t = setTimeout(() => { try { c.kill(); } catch {} end(null); }, timeout);
  c.stdout.on("data", d => { out = (out + d).slice(-8000); });
  c.once("error", () => { clearTimeout(t); end(null); });
  c.once("exit", () => { clearTimeout(t); end(/Available devices/.test(out) ? parseDevices(out) : null); });
});
const cpuName = () => String(os.cpus()[0]?.model || "").replace(/\((R|TM)\)/gi, "").replace(/\bCPU\b|@.*$|\b\d+-Core Processor\b/g, "").replace(/\s+/g, " ").trim();

export async function detectHardware(bin, {env = process.env, timeout = 8000} = {}){
  const gpus = bin ? await listDevices(bin, env, timeout) : null;
  return {platform: process.platform, arch: process.arch, ramGb: +(os.totalmem() / 2 ** 30).toFixed(1), cpu: cpuName(), cores: os.cpus().length, gpus: gpus || [], asked: !!gpus};
}

/* Graphics built into the processor share system memory and are slow with large models, whatever size they report. */
const INTEGRATED = /\bintel\b|\biris\b|\buhd\b|radeon(\(tm\))? (graphics|vega)|llvmpipe|lavapipe|swiftshader|basic render/i;

export function describeHardware(hw){
  // the card the model will run on: a separate one before one built into the processor, then the one with the most memory
  const unified = hw.platform === "darwin" && hw.arch === "arm64", g = [...hw.gpus].sort((a, b) => INTEGRATED.test(a.name) - INTEGRATED.test(b.name) || b.mb - a.mb)[0];
  const parts = [unified ? hw.cpu || "Apple silicon" : g ? g.name : hw.cpu || "This computer"];
  if (g && !unified) parts.push(`${Math.round(g.mb / 1024)} GB graphics memory`);
  parts.push(`${Math.round(hw.ramGb)} GB memory`);
  return parts.join(" · ");
}

/* starter: small enough to be playing within a minute or two. best: the largest tier default that fits comfortably.
   Studio models are never fetched unasked: they are a long download, and `studio` only says whether one would fit. */
export function recommend(hw, catalog, order){
  const unified = hw.platform === "darwin" && hw.arch === "arm64";
  const real = hw.gpus.filter(g => !INTEGRATED.test(g.name)), vram = Math.max(0, ...real.map(g => g.mb)) / 1024;
  const budget = unified ? hw.ramGb * 0.6 : vram >= 3 ? vram * 0.9 : Math.min(hw.ramGb * 0.35, 4);
  const fits = m => m.gb > 0 && m.gb * 1.2 + 0.8 <= budget;
  const defaults = order.map(t => catalog.find(m => m.tier === t)).filter(Boolean);
  const starter = defaults[0] || catalog[0];
  const best = defaults.filter(m => m.tier !== "studio" && fits(m)).pop() || starter;
  const studio = defaults.find(m => m.tier === "studio" && fits(m)) || null;
  const why = unified ? "Apple silicon shares its memory with the GPU, so most of it can hold a model."
    : vram >= 3 ? "The model runs on your graphics card."
    : hw.gpus.length ? "This computer's graphics are built into its processor, so a small model will feel fastest."
    : "No separate graphics card was found, so a small model will feel fastest.";
  return {budgetGb: +budget.toFixed(1), starter: starter.key, best: best.key, studio: studio?.key || "", why};
}
