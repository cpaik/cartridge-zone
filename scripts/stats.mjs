// Snapshots votes and non-bot reviews from submission issues into community/stats.json
// so the live site can browse without hitting unauthenticated GitHub API rate limits.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const repo = process.env.GITHUB_REPOSITORY || "cpaik/cartridge-zone";
const token = process.env.GITHUB_TOKEN || "";
const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "cartridge-zone-stats",
  ...(token ? {Authorization: `Bearer ${token}`} : {})
};

async function ghJson(url){
  const r = await fetch(url, {headers});
  if (!r.ok) throw new Error(`GitHub API ${r.status} for ${url}`);
  return r.json();
}

async function main(){
  const issues = await ghJson(`https://api.github.com/repos/${repo}/issues?labels=submission&state=all&per_page=100`);
  const out = {updated: new Date().toISOString(), issues: {}};
  for (const i of issues){
    const comments = await ghJson(`https://api.github.com/repos/${repo}/issues/${i.number}/comments?per_page=100`);
    const human = comments.filter(c => !/\[bot\]$/.test(c.user?.login || ""));
    out.issues[i.number] = {
      up: (i.reactions?.["+1"] || 0) + (i.reactions?.heart || 0) + (i.reactions?.hooray || 0),
      down: i.reactions?.["-1"] || 0,
      comments: human.length,
      reviews: human.slice(-8).map(c => ({
        user: String(c.user?.login || "player").slice(0, 40),
        at: c.created_at,
        body: String(c.body || "").slice(0, 500)
      }))
    };
  }
  const dest = path.join(root, "community", "stats.json");
  fs.mkdirSync(path.dirname(dest), {recursive: true});
  fs.writeFileSync(dest, JSON.stringify(out, null, 1) + "\n");
  console.log(`Wrote stats for ${Object.keys(out.issues).length} submission issue(s)`);
}

main().catch(e => { console.error(e); process.exit(1); });
