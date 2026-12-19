#!/usr/bin/env node
/* Ask the engine in vendor/ which devices it can use, the same way the app does on first run. A release check:
   it shows the build that is about to ship starts on this operating system and finds its own libraries.
   node scripts/check-engine.mjs */
import path from "node:path";
import {fileURLToPath} from "node:url";
import {findEngine, vendorName} from "../engine.mjs";
import {detectHardware, describeHardware} from "../hardware.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "vendor", "engine", vendorName());
const eng = findEngine([dir]);
if (!eng){ console.error(`No engine in ${dir}. Run: npm run engine`); process.exit(1); }
const env = {...process.env, ...(process.platform === "linux" ? {LD_LIBRARY_PATH: [eng.dir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")} : {})};
const hw = await detectHardware(eng.bin, {env, timeout: 30000});
console.log(describeHardware(hw)); console.log(hw.gpus.length ? hw.gpus : "(no GPU listed; the engine will use the processor)");
if (!hw.asked){ console.error("The engine didn't answer --list-devices."); process.exit(1); }
