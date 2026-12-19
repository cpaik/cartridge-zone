/* Igloo SDK: one file, no build step, no API key.

     <script src="igloo.js"></script>
     <script>
       const line = await igloo.chat([{role: "user", content: "Greet the hero."}]);
     </script>

   The same calls work wherever the game runs:
     - Inside Igloo (uploaded, or on the community shelf), the platform has already put `igloo` on the
       page and this file does nothing. The model is whichever one the player is running.
     - On its own (your dev server, or the game opened from the desktop app), the calls go to the Igloo
       desktop app on this computer: http://127.0.0.1:7717. A page served from localhost needs no pairing.

   The words always come from a model on the player's own machine. There is nothing to sign up for and no bill.

   If you'd rather not use this file at all, the desktop app speaks the OpenAI chat API:
     POST http://127.0.0.1:7717/v1/chat/completions      (any OpenAI SDK, baseURL "http://127.0.0.1:7717/v1", any key)
     POST http://127.0.0.1:7717/ask  {"prompt": "..."}   ->  {"text": "..."}      (for engines where JSON is a chore) */
(() => {
  if (typeof window === "undefined" || window.igloo) return;
  const cfg = {base: "http://127.0.0.1:7717", token: ""};
  // Loaded straight from the desktop app (<script src="http://127.0.0.1:7717/sdk/igloo.js">)? Then that is where to talk.
  try { const u = new URL(document.currentScript.src); if (u.protocol === "http:" && u.pathname === "/sdk/igloo.js") cfg.base = u.origin; } catch {}
  try { const saved = JSON.parse(localStorage.getItem("igloo-sdk") || "{}"); if (saved.base) cfg.base = saved.base; if (saved.token) cfg.token = saved.token; } catch {}
  const fail = (message, code, status) => Object.assign(new Error(message), {code, status});
  const headers = body => ({...(body ? {"Content-Type": "application/json"} : {}), ...(cfg.token ? {Authorization: "Bearer " + cfg.token} : {})});
  async function call(path, body, signal){
    let r;
    try { r = await fetch(cfg.base + path, {method: body ? "POST" : "GET", headers: headers(body), body: body ? JSON.stringify(body) : undefined, signal}); }
    catch (e) { if (e?.name === "AbortError") throw e; throw fail("Igloo isn't running on this computer. Start the desktop app and try again.", "offline", 0); }
    if (r.ok && body?.stream) return r;
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(j.error?.message || `Igloo answered ${r.status}.`, j.error?.code || "error", r.status);
    return j;
  }
  const loose = s => JSON.parse(String(s || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  const store = k => "igloo-save:" + location.pathname + ":" + k;

  const api = {
    get baseURL(){ return cfg.base + "/v1"; },
    standalone: true,
    /* Point at a different address, or at a computer you've paired with: igloo.connect({base, token}). */
    connect(o = {}){ if (o.base) cfg.base = String(o.base).replace(/\/+$/, ""); if ("token" in o) cfg.token = o.token || ""; try { localStorage.setItem("igloo-sdk", JSON.stringify(cfg)); } catch {} return api; },
    /* Is the desktop app there, and is a model running? -> {ready, model, tier, context, level}
       tier is "pocket", "desk", "tower" or "studio"; context is how many tokens the model reads at once (0 if unknown). */
    async info(){ try { const h = await call("/igloo/hello"); return {ready: !!h.running && h.level !== "none", model: h.running, tier: h.tier || null, context: h.context || 0, runtime: "local", provider: "desktop", level: h.level, name: h.name}; } catch (e) { return {ready: false, model: null, runtime: null, provider: "desktop", level: "none", error: e.message}; } },
    /* messages in, the reply text out */
    async chat(messages, opts = {}){ const {signal, ...rest} = opts; const j = await call("/v1/chat/completions", {messages, ...rest}, signal); return j.choices[0].message.content; },
    /* messages in, an object out; pass a JSON schema and the model is held to it */
    async json(messages, schema, opts = {}){ return loose(await api.chat(messages, {temperature: 0.2, ...opts, response_format: schema ? {type: "json_object", schema} : {type: "json_object"}})); },
    /* pick one label for a piece of text -> {label} */
    async classify(text, labels, opts = {}){
      const list = (Array.isArray(labels) ? labels : []).map(String).filter(Boolean);
      if (!list.length) throw new Error("classify() requires a non-empty labels array");
      const sys = (opts.system || "Classify the input into exactly one label.") + ' Return JSON: {"label": "..."}. Allowed labels: ' + list.join(", ");
      const {system, ...rest} = opts;
      const out = await api.json([{role: "system", content: sys}, {role: "user", content: String(text || "").slice(0, 2000)}], {type: "object", properties: {label: {type: "string", enum: list}}, required: ["label"]}, {temperature: 0.1, max_tokens: 40, ...rest});
      return list.includes(out?.label) ? out : {label: list[0]};
    },
    /* for await (const piece of igloo.stream(messages)) ... */
    async *stream(messages, opts = {}){
      const {signal, ...rest} = opts;
      const r = await call("/v1/chat/completions", {messages, ...rest, stream: true}, signal), reader = r.body.getReader(), dec = new TextDecoder();
      let buf = "";
      try {
        for (;;){
          const {value, done} = await reader.read(); if (done) return;
          buf += dec.decode(value, {stream: true});
          const lines = buf.split("\n"); buf = lines.pop();
          for (const raw of lines){
            const line = raw.trim(); if (!line.startsWith("data:")) continue;
            const d = line.slice(5).trim(); if (!d || d === "[DONE]") continue;
            let t = ""; try { t = JSON.parse(d).choices?.[0]?.delta?.content || ""; } catch {}
            if (t) yield t;
          }
        }
      } finally { reader.cancel().catch(() => {}); }
    },
    /* Player features belong to the platform. On its own a game still runs, with the same return shapes:
       saves and best scores go to this browser's storage, and medals simply don't unlock. */
    player: async () => ({name: "Player", level: 1, title: "Newbie", avatar: "", standalone: true}),
    unlockMedal: async id => ({id: String(id), unlocked: false, standalone: true}),
    postScore: async (value, board = "default") => {
      const v = Number(value); if (!Number.isFinite(v)) return {error: "Score must be a number"};
      let prev = null; try { prev = JSON.parse(localStorage.getItem(store("score:" + board)) ?? "null"); } catch {}
      const isBest = prev == null || v > prev; if (isBest) try { localStorage.setItem(store("score:" + board), JSON.stringify(v)); } catch {}
      return {board, best: Math.max(v, prev ?? v), isBest};
    },
    save: async (slot = "default", data) => { try { localStorage.setItem(store("slot:" + slot), JSON.stringify(data ?? null)); return {slot, saved: true}; } catch { return {error: "This browser wouldn't store the save"}; } },
    load: async (slot = "default") => { try { return JSON.parse(localStorage.getItem(store("slot:" + slot)) ?? "null"); } catch { return null; } },
    speak: async () => ({spoken: false, standalone: true}),
    voices: async () => ({engine: "off", voices: []})
  };
  Object.defineProperty(window, "igloo", {value: Object.freeze(api), writable: false, configurable: false});
})();
