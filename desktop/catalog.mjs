/* Models the desktop app can download and run (GGUF files, run by llama.cpp's llama-server). The list itself is catalog.json.
   Only the Hugging Face repo is named there. The file is chosen when a model is installed, from the repo's own file list,
   by `pick` (default: the Q4_K_M quantization). `gb` is the approximate download, shown before that. The first model of a
   tier is that tier's default. Tiers match the web app's (pocket, desk, tower) plus "studio": too large for a browser tab.

   The app also fetches a newer copy of catalog.json from the project's repository now and then, so a new model, or a repo
   that moved, doesn't need a new version of the app. That copy passes through cleanCatalog like everything else: it can name
   models, and nothing more. It cannot add command-line arguments or request options. */
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const RAW = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "catalog.json"), "utf8"));
export const TIERS = RAW.tiers;
export const TIER_ORDER = RAW.order;
export const CATALOG_URL = "https://raw.githubusercontent.com/cpaik/cartridge-zone/main/desktop/catalog.json";

const text = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
export function cleanCatalog(j){
  if (!j || typeof j !== "object" || !Array.isArray(j.models)) return null;
  const seen = new Set(), models = [];
  for (const m of j.models.slice(0, 80)){
    if (!m || typeof m !== "object") continue;
    const key = String(m.key || ""), repo = String(m.repo || "");
    if (!/^[a-z0-9][a-z0-9_.-]{0,40}$/.test(key) || seen.has(key) || !TIER_ORDER.includes(m.tier) || !/^[\w.-]{1,60}\/[\w.-]{1,90}$/.test(repo)) continue;
    const o = {key, tier: m.tier, name: text(m.name, 60) || key, by: text(m.by, 40), repo, gb: Number.isFinite(+m.gb) && +m.gb > 0 && +m.gb < 400 ? +m.gb : 0, note: text(m.note, 240)};
    if (m.think === true) o.think = true;
    if (Number.isInteger(m.ctx) && m.ctx >= 2048 && m.ctx <= 131072) o.ctx = m.ctx;
    if (typeof m.pick === "string" && /^[\w.-]{1,24}$/.test(m.pick)) o.pick = m.pick;
    seen.add(key); models.push(o);
  }
  return models.length ? {version: Number.isInteger(j.version) ? j.version : 0, models} : null;
}
const OWN = cleanCatalog(RAW);
export const CATALOG = OWN.models;
export const CATALOG_VERSION = OWN.version;

/* A guess at the tier of a model we know only by name (one reported by Ollama or LM Studio, or added by hand). */
export function tierForName(name){
  const m = /(\d+(?:\.\d+)?)\s*b\b/i.exec(String(name || "").replace(/q\d+[_a-z0-9]*/gi, ""));
  const b = m ? +m[1] : 0;
  return !b ? "desk" : b < 2 ? "pocket" : b < 6 ? "desk" : b < 20 ? "tower" : "studio";
}
