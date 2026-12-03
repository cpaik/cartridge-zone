/* ---------- the voice chip: characters say their lines out loud, on this device ----------
   Two engines. "kokoro" is Kokoro 82M, a small open text-to-speech model that downloads once and runs on the CPU, so it never
   competes with the game model for GPU memory. "system" uses the voices already installed on the device, and only the ones the
   browser marks as offline: a voice that sends text to a server would break the promise that nothing you type leaves this computer. */
DB.voice = Object.assign({mode:"off", last:"", rate:1, kokoro:false}, DB.voice || {});
const KOKORO_LIB = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js", KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
const V = {tts:null, loading:false, pct:0, err:"", ctx:null, src:null, token:0};
const voiceMode = () => DB.voice.mode;
const voiceLabel = id => `${id[3].toUpperCase()}${id.slice(4)} · ${id[0] === "b" ? "British" : "American"} ${id[1] === "f" ? "woman" : "man"}`;
const defaultVoice = c => VOICE_IDS[hash32(String(c?.character || c?.title || "x")) % VOICE_IDS.length];
const cartVoice = c => VOICE_IDS.includes(c?.speech?.voice) ? c.speech.voice : defaultVoice(c);
function sysVoices(){ try { return speechSynthesis.getVoices().filter(v => v.localService && /^en/i.test(v.lang)); } catch { return []; } }
function pickSysVoice(id){
  const vs = sysVoices(); if (!vs.length) return null;
  const fem = /female|samantha|victoria|karen|moira|tessa|fiona|zira|susan|hazel|aria|jenny|allison|ava|serena|kate|martha|catherine|woman/i, mas = /\bmale|daniel|alex|fred|david|mark|george|james|tom|oliver|guy|ryan|arthur|gordon|aaron|\bman\b/i;
  const score = v => (id[0] === "b" ? /en[-_]GB/i.test(v.lang) : /en[-_]US/i.test(v.lang)) * 2 + ((id[1] === "f" ? fem : mas).test(v.name) ? 3 : (id[1] === "f" ? mas : fem).test(v.name) ? -3 : 0);
  return [...vs].sort((a, b) => score(b) - score(a))[0];
}
function stopVoice(){ V.token++; try { V.src?.stop(); } catch {} V.src = null; try { speechSynthesis.cancel(); } catch {} }
function playPCM(samples, rate){
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false;
  V.ctx = V.ctx || new AC(); if (V.ctx.state === "suspended") V.ctx.resume().catch(() => {});
  const buf = V.ctx.createBuffer(1, samples.length, rate); buf.getChannelData(0).set(samples);
  const src = V.ctx.createBufferSource(); src.buffer = buf; src.connect(V.ctx.destination); src.start(); V.src = src; return true;
}
async function ensureKokoro(){
  if (V.tts || V.loading || PREVIEW) return V.tts;
  V.loading = true; V.err = ""; V.pct = 0; renderVoiceUi();
  try {
    const k = await import(KOKORO_LIB);
    V.tts = await k.KokoroTTS.from_pretrained(KOKORO_MODEL, {dtype:"q8", device:"wasm", progress_callback:p => { if (p?.status === "progress" && /\.onnx/.test(p.file || "") && Number.isFinite(p.progress)){ const n = Math.round(p.progress); if (n !== V.pct){ V.pct = n; renderVoiceUi(true); } } }});
    DB.voice.kokoro = true; save();
  } catch (e) { console.error(e); V.err = String(e?.message || e).slice(0, 160); }
  V.loading = false; renderVoiceUi(); return V.tts;
}
/* Say one line. Resolves true if something was spoken. A newer line, a new turn or leaving the game cuts the old one off. */
async function sayLine(text, c, force){
  stopVoice(); const mode = force || DB.voice.mode; text = String(text || "").slice(0, 600).trim();
  if (mode === "off" || !text) return false;
  const id = cartVoice(c), speed = clamp((+c?.speech?.speed || 1) * (+DB.voice.rate || 1), 0.6, 1.5), my = V.token;
  if (mode === "kokoro"){
    if (!V.tts && DB.voice.kokoro) ensureKokoro();   // already downloaded: load it in the background and use a system voice meanwhile
    if (V.tts) try { const a = await V.tts.generate(text, {voice:id, speed}); if (my !== V.token) return false; if (playPCM(a.audio, a.sampling_rate)) return true; } catch (e) { console.warn("Kokoro failed, using a system voice", e); }
  }
  if (my !== V.token || !sysVoices().length) return false;
  try { const u = new SpeechSynthesisUtterance(text), v = pickSysVoice(id); if (v) u.voice = v; u.lang = v?.lang || "en-US"; u.rate = speed; speechSynthesis.speak(u); return true; } catch { return false; }
}
function setVoiceMode(mode){
  if (mode !== "off") DB.voice.last = mode; DB.voice.mode = mode; save(); if (mode === "off") stopVoice();
  if (mode === "kokoro" && !V.tts) ensureKokoro();
  renderVoiceUi();
}
/* The speaker button on the play screen: off, or back to whichever engine was used last. */
function toggleVoice(){
  if (DB.voice.mode !== "off") return setVoiceMode("off");
  const want = DB.voice.last || (DB.voice.kokoro ? "kokoro" : sysVoices().length ? "system" : "");
  if (!want){ toast("Pick a voice engine on the Console page"); location.hash = "#console"; return; }
  setVoiceMode(want); if (G && !G.over){ const last = [...G.history].reverse().find(m => m.role === "assistant"); if (last) sayLine(last.content, G.cart); }
}
function renderVoiceUi(light){
  const b = $("#voiceBtn"); if (b){ const m = DB.voice.mode; b.textContent = V.loading ? `Voice: loading ${V.pct}%` : m === "off" ? "Voice: off" : m === "kokoro" ? "Voice: Kokoro" : "Voice: on"; b.classList.toggle("on", m !== "off"); b.setAttribute("aria-pressed", m !== "off"); }
  if ($("#v-console").classList.contains("on")){ const p = $("#voicePanel"); if (p && light){ const s = p.querySelector("[data-kstatus]"); if (s) s.textContent = `Downloading… ${V.pct}%`; } else if (p) p.outerHTML = voicePanel(); }
}
function voicePanel(){
  const m = DB.voice.mode, sys = sysVoices().length;
  const opt = (id, title, sub, ok = true) => `<button type="button" role="radio" aria-checked="${m === id}" class="${m === id ? "on" : ""}" data-vmode="${id}" ${ok ? "" : "disabled"}><b>${title}</b><small>${sub}</small></button>`;
  const kstat = V.loading ? `Downloading… ${V.pct}%` : V.tts ? "Kokoro is loaded and ready." : DB.voice.kokoro ? "Downloaded. It loads when a character first speaks." : PREVIEW ? "Not available in this preview." : "Not downloaded yet. Choosing it starts the download.";
  return `<div id="voicePanel"><div class="shelfh" style="margin-top:30px"><h2>Voice chip</h2><span class="small">Characters can say their lines out loud. Like everything else here, the speech is made on this device.</span></div>
    <div class="panel"><div class="seg" role="radiogroup" aria-label="Voice engine">
      ${opt("off", "Off", "Read the lines yourself.")}
      ${opt("kokoro", "Kokoro 82M", "An open speech model with 28 voices. About 90 MB, downloaded once. Runs on the CPU, so it doesn't take memory from the game model.", !PREVIEW)}
      ${opt("system", "This device's voices", sys ? `Uses ${sys} offline ${sys === 1 ? "voice" : "voices"} already on this device. No download; quality varies.` : "This browser has no offline English voices, so this isn't available here.", !!sys)}
    </div>
    <p class="small" data-kstatus style="margin:10px 0 0">${esc(kstat)}${V.err ? ` Couldn't load Kokoro: ${esc(V.err)}` : ""}</p>
    <div class="g2" style="margin-top:10px;align-items:end"><div><label for="vRate">Speaking speed <b class="rv" id="vRateV">${(+DB.voice.rate).toFixed(2)}×</b></label><input id="vRate" type="range" min="0.7" max="1.3" step="0.05" value="${+DB.voice.rate}"></div>
      <div class="row"><button type="button" class="ghost sm" data-vtest ${m === "off" ? "disabled" : ""}>Hear a sample</button><span class="small">Each cart picks its character's voice; carts without one get a voice from the character's name.</span></div></div></div></div>`;
}
function voiceClick(b){
  if (b.dataset.vmode) return setVoiceMode(b.dataset.vmode);
  if (b.dataset.vtest != null) sayLine("You're holding that star chart upside down. Either you're a genius, or the train isn't the only thing that's lost tonight.", {character:"Juno", speech:{voice:"af_heart"}});
}
document.addEventListener("input", e => { if (e.target.id === "vRate"){ DB.voice.rate = +e.target.value; save(); const o = $("#vRateV"); if (o) o.textContent = (+e.target.value).toFixed(2) + "×"; } });
try { speechSynthesis.addEventListener("voiceschanged", () => renderVoiceUi()); } catch {}
$("#voiceBtn").onclick = toggleVoice;
addEventListener("hashchange", stopVoice);
