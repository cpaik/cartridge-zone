#!/usr/bin/env node
/* Gather what the installed app serves into stage/site: the page, the SDK, and the built-in and community games.
   The page is the repository's built file. index.html is used once it carries the desktop support; until then, dev.html. */
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, "..", ".."), out = path.resolve(here, "..", "stage", "site");
fs.rmSync(out, {recursive: true, force: true}); fs.mkdirSync(out, {recursive: true});
const live = path.join(repo, "index.html"), page = fs.existsSync(live) && fs.readFileSync(live, "utf8").includes("stationBoot") ? live : path.join(repo, "dev.html");
if (!fs.readFileSync(page, "utf8").includes("stationBoot")) throw new Error(`${page} has no desktop support. Run: python3 build.py dev.html`);
fs.copyFileSync(page, path.join(out, "index.html"));
for (const dir of ["sdk", "games", "community"]) if (fs.existsSync(path.join(repo, dir))) fs.cpSync(path.join(repo, dir), path.join(out, dir), {recursive: true});
console.log(`Site staged from ${path.basename(page)} into ${path.relative(process.cwd(), out)}`);
