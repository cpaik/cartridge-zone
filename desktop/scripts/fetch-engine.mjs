#!/usr/bin/env node
/* Put the pinned llama.cpp build where the app and the installer expect it: vendor/engine/<os>-<arch>/.
   node scripts/fetch-engine.mjs [--platform darwin|win32|linux] [--arch x64|arm64] [--if-missing] */
import path from "node:path";
import {fileURLToPath} from "node:url";
import {ENGINE, fetchEngine, findEngine, vendorName} from "../engine.mjs";

const a = process.argv.slice(2), val = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
const platform = val("--platform") || process.platform, arch = val("--arch") || process.arch;
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "vendor", "engine", vendorName(platform, arch));
if (a.includes("--if-missing") && (findEngine([dest], platform) || process.env.CZ_LLAMA_SERVER)) process.exit(0);
if (!ENGINE.builds[`${platform}-${arch}`]){
  // Not fatal for running from source: the station falls back to a llama-server on the PATH.
  console.warn(`No ready-made llama.cpp build for ${platform} ${arch}. Install llama.cpp yourself, or set CZ_LLAMA_SERVER.`);
  process.exit(a.includes("--if-missing") ? 0 : 1);
}
let last = 0;
try {
  const e = await fetchEngine(dest, {platform, arch, onProgress: (d, t) => { const p = t ? Math.floor(d / t * 10) : 0; if (p !== last){ last = p; process.stdout.write(`\rllama.cpp ${ENGINE.tag} for ${platform} ${arch}: ${p * 10}%`); } }});
  console.log(`\nEngine ready: ${e.bin}`);
} catch (e) {
  console.error("\n" + e.message);
  process.exit(a.includes("--if-missing") ? 0 : 1);   // from source, the station will try again itself when a model is first started
}
