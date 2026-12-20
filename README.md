# Igloo

*Formerly Cartridge Zone. The repository and the site address still carry the old name.*

A prototype "Newgrounds for local AI": a game portal where every game runs on a small open model inside the player's browser, using WebGPU. Nothing runs on a server.

**Play:** https://cpaik.github.io/cartridge-zone/

## How it works

- **The runtime is the console.** One model (via [WebLLM](https://github.com/mlc-ai/web-llm)) downloads once and stays cached in the browser — or you can connect a local OpenAI-compatible server (Ollama / LM Studio) even without WebGPU. Carts name a tier, never a model, so the lineup can change without touching a single game. The default for each tier (sizes are GPU memory with half-precision shaders):
  - Pocket: LFM2.5 1.2B, about 1.0 GB
  - Desk: Qwen 3.5 2B, about 2.2 GB
  - Tower: Qwen 3.5 9B, about 6.4 GB
  - Local server: Ollama (`http://localhost:11434/v1`) or LM Studio (`http://localhost:1234/v1`). Whatever runs there counts as Tower.

  Each tier also offers alternatives (Gemma 3 and 4, Ministral 3, Phi-4 mini, Qwen 2.5 and 3, and the original Llama 3.2 / Hermes 3 / Llama 3.1 lineup as "classics"). See [Console and models](#console-and-models). A built-in **Storage & Cache Manager** shows browser quota and deletes cached models.
- **Games are cartridges.** Each one is a character, rules and meters in a few KB, so loading a new game is instant.
- **Rules decide, the model voices.** Playtests showed small models can't keep score: a 1B model never emitted stat tags, contradicted dice results, and agreed to prices the game didn't record. So every number comes from code:
  - Dating sims score what you say against each character's likes and dislikes.
  - The d20 game rolls real dice and resolves outcomes.
  - The bazaar parses your offer and runs the merchant's counteroffers.

  The model writes only the character's short reply, given a stage direction. On Desk and up, the model's read of your line adds a small nudge to the score.

## Console and models

The **Console** page (`#console`) is where a player chooses what runs on their GPU:

- **Every model in every tier**, with its size, who made it, and Install / Start / Remove buttons. The catalog is `src/models.js`; each id and size is checked against a snapshot of the published WebLLM model list by `node test/platform.js`.
- **Audition:** plays the same 12 fixed turns from the four built-in games (kind, rude, off-topic, a prompt injection, a one-word reply) through the running model, with the same rules and directions a real game uses. It reports how many replies were usable as written, speed, and a grade, and saves the result on the model's card. This is the tool for deciding which model should be a tier's default.
- **Reasoning models** (Qwen 3 and 3.5) run with thinking switched off, and any `<think>` text is stripped before a line reaches the page, the game history or an uploaded game.
- **Returning players keep what they have.** If someone already has a classic model installed and not the new default, their tier keeps using it and the runtime strip offers the newer one.

**Voices.** The *Voice* chip on every play screen reads the character's lines aloud. Two engines, both on the device: [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (an 82M text-to-speech model, about 90 MB, 28 English voices, downloaded once) or the browser's own offline voices. Carts can name a voice for their character. There is no microphone input: the browser's speech recognition can send audio to a server, which would break the promise that nothing leaves the device.

## Desktop app

`desktop/` is a Steam-style launcher: one program that downloads models, runs them, and lets every game use them, whether the game is in the app's window, a browser tab, or your phone.

**Install.** Download the installer from [Releases](https://github.com/cpaik/cartridge-zone/releases/latest): a `.dmg` for Mac (Apple silicon), a setup `.exe` for Windows, an AppImage for Linux. Everything is inside it, including the model engine (a pinned build of [llama.cpp](https://github.com/ggml-org/llama.cpp)). There is nothing else to install.

**First run is one screen and one button.** The app looks at the computer (it asks the engine which GPUs it can use), names the best model that fits, and shows three switches: phone play, automatic updates, start at login. Press *Download and set up* and it:

1. downloads a small starter model (under 1 GB) and starts it, so you can play within a minute or two;
2. keeps downloading the best model for your hardware in the background, checks it, and switches to it by itself;
3. offers to add your phone (two QR codes, see below).

After that there is nothing to manage. The first request from any game starts the model. A model nobody has used for 20 minutes is put away, and comes back on the next request. Closing the window leaves the app in the tray so a phone can keep playing.

**Phone.** The phone reaches the computer through a [WireGuard](https://www.wireguard.com/) tunnel, so everything between them is encrypted and only phones you have added can connect at all. Adding one takes two scans from the Models page:

1. In the WireGuard app (free, iOS and Android): **+**, *Create from QR code*, scan the first code, switch the tunnel on. The code is a profile made for that phone, with its own key.
2. With the camera: scan the second code and open the link. The page opens already paired.

How it is built:
- **Nothing to install on the computer.** The app ships a user-space WireGuard endpoint ([wireproxy](https://github.com/whyvl/wireproxy): wireguard-go with its own small network stack), pinned and checksummed like the model engine. No driver, no administrator prompt, no new network adapter. It listens on one UDP port, and only while at least one phone is paired.
- **The tunnel leads to one place.** Inside it there is a single address, `10.177.17.1`, port 80, which is the app. The phone's profile routes only that address, so the rest of the phone's traffic is untouched.
- **Tunnel traffic is never trusted as the computer itself.** It arrives on its own listener and can only ever be a paired device: it can play, but not install models, add phones or change settings.
- **Removing a phone removes its key.** After that it cannot reach the computer at all. The phone's private key is generated for the QR code and not kept.
- **Away from home** is a switch. The app asks your router (UPnP, then NAT-PMP) to forward the tunnel's UDP port and gives the phone a second, *Away* profile with your home's public address. If the router won't do it, forward the port yourself and enter your address or a dynamic-DNS name. WireGuard does not answer packets that aren't signed by a paired phone, so the open port is silent to everyone else. This cannot work when your provider shares one public address between customers (the app says so when it sees that).
- **Without WireGuard:** *Pair without it* keeps the simple mode: one camera scan, same Wi-Fi only, plain http.

Carts you keep on the computer appear on the phone.

**Updates.**
- *The app* checks GitHub Releases, downloads a new version in the background (verified against the hash published with it) and installs it when you quit, or at once from *Restart to update*. On a Mac this needs a signed build (see below); an unsigned one tells you a new version exists and links to the download.
- *The model list* (`desktop/catalog.json`) is also fetched from this repository once a day, so a new model or a repo that moved doesn't need a new app. That file can only name models. It cannot add engine options, and a model is only ever downloaded when you ask.
- *The engine* is pinned to one llama.cpp release with a checksum per platform (`desktop/engine.mjs`), and the WireGuard helper to one wireproxy release (`desktop/tunnel.mjs`). They change only with a new version of the app.

**Models live on disk, outside the browser,** in `~/.igloo/models`. The Models page lists what is installed and what is available, with resumable, checksummed downloads from Hugging Face. Because nothing has to fit in a browser tab there is a fourth tier, **Studio**, for models like Muse Glimmer 30B; a Studio model is never downloaded unasked. You can add any GGUF repo by name, a `.gguf` file you already have, or point the app at Ollama or LM Studio and use their models from the same list.

**Who can use it.** Three levels, decided for every request:

- *The app's own page* can do everything. Being on the computer is not enough for that: the app writes a key into its page when you open it yourself (the app window, a typed address, a bookmark), and never when another site or a script opened it. A page without the key can play, not manage.
- *A paired device*, a page served from `localhost` (a developer's game), or a local program can chat, start an installed model and read the library.
- *Nobody else* gets past hello: other sites are refused, the port is closed to the network until phone play is on, and only a hash of each device's token is kept.

**What a game can't do.** Games are other people's code, so the app assumes the worst of them:

- A game runs in a sandboxed frame with no network. Its policy is always the first thing in the frame, and the page around it forbids the frame from loading or becoming any other page, so a game can't navigate itself somewhere that has no policy.
- A game talks to the model and nothing else. Only chat fields are passed to the engine, with a ceiling on length; no file paths, switches or other models get through.
- A cart is text and numbers. Angle brackets are replaced when a cart is read, and cart text is escaped where it is shown, so a shared cart can't carry script into the page.
- The model engine's own port has a key that only the app knows, and refuses cross-origin use. A web page can't go around the app to it.
- The app window loads the app's page and nothing else. It opens only `https` links, in your browser. It grants no camera, microphone, location or device access.
- The app's page can't be put in a frame by another site.

Not covered: a game can still ask the browser for a WebRTC connection (the app removes the API from the game and limits it in the desktop window, but a browser has no switch that turns it off for a frame), and a game that is allowed to load scripts from the public CDNs is trusting those CDNs.

**It measures instead of guessing.** Every reply updates a running tokens-per-second figure for the model that gave it. The Models page shows it per model and says so when the one you are running is too slow to feel like conversation.

**What it talks to.** Hugging Face, for a model you asked for. GitHub, for app updates and the model list. Your own router, if *away from home* is on. Nothing you type in a game leaves the computer. The window loads its fonts from the app itself, and the browser engine's own background network features are switched off.

**Not built yet:** a relay for homes whose provider shares one public address, syncing your profile between devices, and Intel Macs (llama.cpp publishes no ready-made build for them).

### Running from source

```
cd desktop
npm install
npm start                 # the app window; fetches the pinned engine into vendor/ the first time
npm run demo              # scripted replies instead of a model, everything "installed"
npm run demo:first-run    # the same, starting from the first-run screen with pretend downloads
node station.mjs          # no window: just the local service, at http://127.0.0.1:7717
```

`node station.mjs` needs only Node 20 and has no dependencies. If it finds no engine or WireGuard helper it downloads the pinned builds itself into `~/.igloo`. To use your own, set `IGLOO_LLAMA_SERVER` to the path of `llama-server` and `IGLOO_WIREPROXY` to the path of `wireproxy`.

### Releasing the desktop app

`.github/workflows/desktop.yml` builds the installers on GitHub's Mac, Windows and Linux machines.

- **Every pull request** that touches the app runs the tests, builds all three installers and attaches them to the run (*Artifacts*, at the bottom of the run's page). That is where to get a `.dmg` or `.exe` to try before a release.
- **To release:** set `version` in `desktop/package.json`, then push a tag with the same number (`git tag v0.2.0 && git push origin v0.2.0`). The workflow puts the installers on a *draft* release. Publishing the draft is what installed copies see as an update.
- **Signing** is optional and switched on by repository secrets. Without it the installers work, with a warning on first open (Mac: open it once, then choose *Open Anyway* in System Settings → Privacy & Security; Windows: *More info* → *Run anyway*), and Macs can't update themselves in place. An unsigned Mac build is still signed ad hoc as a whole, so macOS offers *Open Anyway* instead of calling the app damaged.
  - Mac: `MAC_CERTIFICATE_P12_BASE64`, `MAC_CERTIFICATE_PASSWORD` (a Developer ID Application certificate), and `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` for notarization.
  - Windows: `WINDOWS_CERTIFICATE_PFX_BASE64`, `WINDOWS_CERTIFICATE_PASSWORD`.
- **To move to a newer llama.cpp:** change `tag`, the file names and the checksums in `desktop/engine.mjs`. Running the workflow by hand with *engine check* ticked starts the bundled engine on each system and prints the devices it finds, and brings up a real WireGuard tunnel on loopback with the bundled helper (`scripts/check-engine.mjs`, `scripts/check-tunnel.mjs`).
- `npm run dist` builds the installer for the system you are on, into `desktop/dist/`.

`node test/station.mjs` tests the service against a fake Hugging Face, a fake llama.cpp release, a fake `llama-server`, a stand-in for the WireGuard helper and a fake router: permissions, pairing, downloads, the engine fetch, first-run setup, starting and idling a model, WireGuard keys and profiles, what tunnel traffic may do, removing a phone, and port mapping.

## Build a game for the platform

A game needs one call. Include the SDK and ask for words:

```html
<script src="http://127.0.0.1:7717/sdk/igloo.js"></script>
<script type="module">
  const line = await igloo.chat([{role: "user", content: "Greet the hero."}]);
  const mood = await igloo.json([{role: "user", content: "How does the innkeeper feel?"}],
                                    {type: "object", properties: {mood: {type: "string", enum: ["warm", "wary"]}}});
  for await (const piece of igloo.stream([{role: "user", content: "Describe the cave."}])) print(piece);
</script>
```

- **No key, no account, no bill.** The words come from whatever model the player is running on their own machine.
- **See it live.** The app's *Developers* page has these samples with copy buttons and a *Try it* box that calls the model you have running.
- **The same code runs everywhere.** On your dev server (any `localhost` port) it talks to the desktop app. Uploaded to Igloo, the platform has already provided `igloo` and the SDK steps aside; there the game also gets medals, scores, saves and voices.
- **Not a web game?** The desktop app speaks the OpenAI chat API at `http://127.0.0.1:7717/v1`, so any OpenAI client works with that base URL and any key. For engines where building JSON is a chore there is `POST /ask` with `{"prompt": "..."}`, which answers `{"text": "..."}`; add a `"schema"` and you also get `"data"`.
- Requests are answered one at a time, in order, so a game never has to manage the GPU.
- **Quick answers.** Some models think before every answer, which is most of the wait for a one-line reply. Add `reasoning_effort: "none"` to a call (`igloo.chat(messages, {reasoning_effort: "none"})`) when the answer needs no working out: a line of dialogue, a short note, a reflex. `"low"`, `"medium"` and `"high"` ask for more thought. The app makes the word true for the model that is running, including models with no off switch of their own, and their thinking never reaches the game or counts against the `max_tokens` the game asked for. A model in the browser ignores it.

## Development

- `src/rules.js`: all game rules (pure functions)
- `src/models.js`: tiers, the model catalog, model choice, reasoning-text filters, audition scoring (pure)
- `src/meta.js`: daily challenge, streaks, coins, and the cart wizard's draft builder and balancer (pure)
- `src/console.js`: the Console page and the audition
- `src/voice.js`: spoken lines (Kokoro or the browser's offline voices)
- `src/wizard.js`: the cart wizard
- `src/club.js`: coins, the shop, the daily challenge, favourites and challenge links
- `src/station.js`: the page's side of the desktop app (finding it, pairing, first-run setup, the Models panel, the Developers page)
- `desktop/station.mjs`: the desktop app's local service. `desktop/catalog.json` (+ `catalog.mjs`): its model list. `desktop/engine.mjs`: the pinned llama.cpp build and how it is fetched. `desktop/hardware.mjs`: what this computer can run. `desktop/qr.mjs`: QR codes. `desktop/tunnel.mjs`: the phone's WireGuard tunnel (keys, profiles, the pinned helper). `desktop/portmap.mjs`: asking the router for a port (UPnP, NAT-PMP). `desktop/main.cjs`: the Electron window, tray and updater. `desktop/fonts/`: the page's fonts, bundled.
- `sdk/igloo.js`: the game SDK
- `src/carts.js`: the four built-in games and the editor templates, in the same v3 format players use
- `src/format.js`: cart format v3 sanitising and validation, shared with the shelf Action
- `src/editor.js`: the cart maker, health check and test bench
- `src/shelf.js`: play links and the community shelf
- `src/player.js`: profile, avatar, XP, medals, scores, autosave, hints
- `src/discover.js`: browse, search, game and creator pages, votes, onboarding
- `scripts/shelf.mjs`, `scripts/stats.mjs`, `.github/`: the submission pipeline, community stats snapshotter, and CI checks
- `src/arcade.js`: uploaded games, the hardened sandbox, OpenAI-compatible bridge, and live Model Inspector
- `games/`: bundled games: the three Studio games, and two small examples (`zoltar.html`, `starter.html`)
- `src/app.js`: the UI, local server adapter, portraits, Web Audio SFX, and model calls
- `python3 build.py index.html`: assembles the single-file page. Work that hasn't been playtested on a real GPU is built to `dev.html` first (`python3 build.py dev.html`, served at `/dev.html`) and promoted to `index.html` afterwards.
- `node test/unit.js`, `node test/sim.js`, and `node test/mc.js`: unit tests, scripted players, and Monte Carlo balance checks
- `node test/platform.js`: the model catalog, reasoning-text filters, daily picks, streaks, coins, wizard drafts and the per-tier budget for games
- `node test/games.js`: the rules of the bundled Studio games, with no model
- `node test/station.mjs`: the desktop service (permissions, pairing, downloads, the engine, first-run setup, running a model, the game endpoints)
- `?dev` in the URL exposes `window.CZ` for scripted playtests against a real model. `CZ.fake(engine, tier, modelKey)` swaps in a scripted engine so the real code paths can be tested without a GPU.

## Make a cart (no code)

**Cart wizard.** Describe a game in a sentence or two and the model on your GPU drafts the whole cart: the character, how they talk, the rules that move the meters, the endings. It asks the model a handful of small JSON questions rather than for one big document, falls back to defaults for any answer it can't use, then balances the draft so a sharp player can win it. The draft opens in the editor, unsaved, for you to change.

The cart maker at `#make` builds any of three game types from plain data:

- **Conversation:** up to three meters, each with its own direction, win and lose points, drift and per-turn cap. Rules say which phrases move which meters and how the character reacts.
  - Phrase syntax: `astronom*` (any ending), `#k` (any number), `phone .. away` (words in between), plus "unless" exceptions.
  - **Story beats & flags:** rules can optionally require/set flags, show narrator scene beats, and append memory notes to both the character prompt and the player's Notebook.
  - **Model judge calibration:** add Good / Bad / Neutral example lines so Desk, Tower, and local servers nudge scores and catch paraphrases.
  - Personality sliders set how easily the character is won over or offended. You can also edit reaction directions, mood names and built-in instincts (kindness, insults, questions…).
- **Dice encounter:** a d20 standoff. You set the foe, HP, the price to pass, DCs, damage, the player's stats, and up to 4 **custom actions** (with their own trigger phrases, stat, DC, and effect).
- **Haggle:** you set the item, asking price, budget, secret floor, patience and how fast the merchant comes down.

Every cart gets voice controls (persona, example lines, reply length, creativity, and which voice reads the character aloud), a scene narration, endings, suggested lines and cover art.

While you edit, a **health check** simulates a sharp player and a careless one to flag carts that can't be won or lost. For dice games it runs hundreds of simulated games per strategy. A **test bench** shows which rules fire for any line you type. Carts share as a few KB of JSON.

## Upload a game (bring your own code)

Any self-contained HTML game that calls the OpenAI chat API runs at `#upload`, unchanged:

- `POST /v1/chat/completions`, including `stream: true` and `response_format` JSON mode
- `GET /v1/models`
- the official `openai` JS SDK with `baseURL: "https://igloo.local/v1"`

Calls are answered by the model on the player's GPU, through a bridge from the sandboxed frame. Games run with `sandbox="allow-scripts allow-forms allow-modals allow-pointer-lock"` and automatically get a **strict offline** CSP (zero network access) unless they import from allowed public script CDNs, in which case they are clearly labeled and still run with `connect-src 'none'`. Uploaded games also get a collapsible **Model Inspector** for live debugging, custom cover/tags metadata, and helper APIs: `igloo.chat()`, `igloo.stream()`, `igloo.json()`, `igloo.classify()`, `igloo.player()`, `igloo.unlockMedal()`, `igloo.postScore()`, `igloo.save()`, and `igloo.load()`. `igloo.speak(text, {voice, speed})` reads a line aloud with the player's chosen voice engine (it does nothing if they have voices off), and `igloo.voices()` lists what's available. See `games/zoltar.html` and `games/starter.html`.

## Players

- **Profiles:** a name, an avatar built from parts, and levels earned through XP from playing, winning and medals. Some avatar items unlock with levels or specific medals (win Ezra's date for the fangs; pay Grukk's toll for his tiny hat).
- **Medals:** each cart defines its own, from 5 to 100 points. They can trigger on a win, a specific ending, a fast win, a rule firing, a meter's final value, a natural 20, a bargain price and more, and can be secret until earned. Carts without medals get three basics.
- **Personal bests and autosave:** every finished game is scored, and an unfinished game appears under *Continue playing*.
- **Hints and how-to-play:** each game shows its goal, and players get two hints per game.
- **Coins:** every finished game pays coins (playing, winning, a first clear, medals, the daily challenge, beating a friend's score). Coins are only earned by playing; there is nothing to buy with money.
- **Shop:** spend coins on avatar parts and frames at `#shop`. Level and medal unlocks still exist alongside.
- **Daily challenge:** one cart a day, the same for everyone, sometimes with a twist (two fewer turns, a colder start, no hints). Finishing it on consecutive days builds a streak that pays a growing bonus.
- **Challenge links:** the end screen offers *Challenge a friend*. The link carries the cart, your score and your avatar, and the friend's game shows the score to beat. Like play links, it's all in the URL.
- **Favourites:** a heart on every game, and a *Your favourites* sort.
- **Discovery:** one browse grid with search, sorting and tags, game pages with medals and reviews, and creator pages.
- **Community votes and reviews:** community games show votes and reviews read from their GitHub submission issues (reactions and comments), so there's no server to run.

Uploaded games get the same features through `igloo.player()`, `igloo.unlockMedal()`, `igloo.postScore()`, `igloo.save()` and `igloo.load()`. Everything here is stored in the player's own browser.

## Share and publish

- **Play links:** the cart maker's Share panel and every play screen offer *Copy play link*. The whole cart is compressed into the URL (about 2 KB), so anyone who opens it can play immediately and save or remix it. Small uploaded games work the same way.
- **The community shelf** is published from this repo, so it needs no server:
  1. *Submit to the shelf* opens a pre-filled GitHub issue (`.github/ISSUE_TEMPLATE/cart.yml` or `game.yml`).
  2. `.github/workflows/shelf.yml` runs `scripts/shelf.mjs`. It validates the submission with the same code the site uses (`src/format.js`) and comments with the result.
  3. A maintainer adds the **approved** label. The Action writes the item to `community/index.json` (games go to `community/games/`), closes the issue and rebuilds the site.

  Games over 60 KB come in by pull request instead.

## Studio games

Three bundled games are built for a Studio model (Muse Glimmer 30B or similar) in the desktop app. The four carts below ask a small model for one short line at a time. These ask for the things a small model can't do: invent a consistent case, play several people who each know different things, read a free-text order and turn it into a plan, act on its own judgement inside a simulation.

- **Whiteout** (`games/whiteout.html`): a new fair-play mystery every time. Code builds the puzzle: who was where each hour, who did it, who is lying for another reason, which find proves what. It is checked to have exactly one answer. The model invents the place and the five people, plays all of them from a private page each (an innocent's page never says who did it), and after every answer notes what the suspect claimed. A claim goes in the notebook only if it matches what that suspect is holding to, so a slip can't plant a false fact. The notebook finds contradictions by itself; you break a liar by confronting them with one.
- **Hearthkeeper** (`games/hearthkeeper.html`): eight weeks of polar night, forty people, a council of four. You rule by writing orders in your own words. The model reads the order into a plan (hands per job, rations, a decision), and you see how it was understood before anything happens. Code does every sum. Each councillor is played with a memory of the whole season, a faction to speak for and a private goal they only state once they trust you. Promises you make in conversation are written down and fall due with your next order.
- **Inside Voice** (`games/inside-voice.html`): a heist where you are the planner on the radio. Three specialists are each run by the model, each told only what they can see or hear from where they stand, each with a temperament (greedy, jumpy, cocky, literal, loyal). They decide what to do about what you say. The building, the guards' rounds, locks, cameras and every roll are code; an action a crew member can't legally take simply doesn't happen.

The same rule as the carts, moved up a level: **the model proposes, code disposes.** Every answer from the model is held to a JSON schema by the engine and then cleaned again by the game, so nothing it says can add food, open a door or name the wrong culprit. Each game keeps all of its rules in a `<script id="core">` block with no page and no model in it. `node test/games.js` loads those blocks and checks them: 2,000 generated mysteries each have one solution and can be finished in time; 500 seasons stay inside the rules whatever the "model" answers; 1,000 buildings are sound and a crew fed rubbish never walks through a wall.

- On a smaller model the game page says so and offers the way to a Studio model, or *Play anyway*.
- With no model at all (`?mock`, or a call that fails) each game still plays on plain rules: suspects speak in bare statements, orders are read by counting words, the crew follows instructions literally.
- A game asks for a tier with `"runtime": "studio"` in `games/manifest.json`, or *Built for: Studio* on the upload form.
- `igloo.info()` tells a game what it is running on: `tier`, `context` (tokens), and `budget` (`chars` it may send, `maxTokens` it may ask for). A model in the browser gets about 14,000 characters and 1,024 tokens per call; a desktop model with a 16k window gets about 37,000 and 4,096.

**Played on the real model.** All three were played to their endings on Muse Glimmer 30B (Q4) in the desktop app on an Apple-silicon Mac Studio, at about 43 tokens a second. A Whiteout case is 25 calls and about two minutes of model time; a Hearthkeeper season about 35 calls and four minutes; an Inside Voice beat takes 2 to 6 seconds for the three crew. Short answers (a suspect's line, a crew move, a clerk's note, a week's report) are asked for straight away with `reasoning_effort: "none"` and come back in 1 to 5 seconds. The calls left to think (drafting a case or a settlement, reading an order into a plan, the final scenes) take 10 to 35. Three things the real model taught that the tests could not:

- A model told at the end of a long page to change its story often doesn't, after saying the old one three times. Put the turn in the question, and check the answer in code anyway.
- Answering without thinking, a model asked to "use every fact" reads the facts back. Ask for what the facts don't already say.
- A secret on a character's page gets told to anyone who asks nicely. If they mustn't say it yet, it mustn't be on the page yet.

Not tried on any other model, or on any other machine.

## Built-in games

- *Last Train to Meridian* (dating sim)
- *Blind Date With a Vampire* (dating sim with two competing meters)
- *The Goblin Tollbridge* (d20 tabletop game)
- *The Brass Bazaar* (haggling roleplay)

The cart maker also offers four templates: a barista dating sim, a murder-mystery interrogation, a troll encounter and a lamp seller. Ratings and plays are stored only in your own browser.

## Requirements

You need a WebGPU browser: Chrome or Edge, Safari 26+, or Firefox 141+ on Windows. Add `?mock` to the URL for a scripted demo that runs without a model.

## Run locally

```
python3 -m http.server 8000
# open http://localhost:8000
```
