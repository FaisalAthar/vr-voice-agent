/* The headset page: listen, transcribe, ask the agent, speak the reply. */
import { LANGUAGES, normalizeAgent, takeSentences, speakable } from "../shared/agent.js";
import { api, local, getSettings, saveSettings, serverUrl, testModeReply, esc, $, $$, params } from "./common.js";

/* ---------------- state ---------------- */
const S = {
  agent: null,
  serverMode: false,      // agent comes from the server (AI on), or from this browser (test mode)
  messages: [],           // [{role, content}] sent to the chat model
  state: "off",           // off | idle | listening | transcribing | thinking | speaking
  mode: ["tap", "hold", "free"].includes(params.get("mode")) ? params.get("mode") : (localStorage.getItem("vva.mode") || "tap"),
  turnCtrl: null,         // AbortController for the current reply
  lastReply: "",
  session: Number(params.get("session")) || 0,   // which game session this reflection follows
  gameContext: (params.get("context") || "").slice(0, 1500),  // what the game recorded (from the link or from Unity)
  startedAt: 0,
  ended: false,
  missed: 0,              // hands-free: listens in a row with nothing heard
};
// For testing only: &limit=0.5 overrides the time limit (minutes)
const LIMIT_OVERRIDE = params.has("limit") ? Number(params.get("limit")) : null;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

/* ---------------- Unity bridge (Vuplex 3D WebView) ----------------
   Messages to Unity:  {type:"state", state}, {type:"user", text}, {type:"agent", text},
                       {type:"level", value 0..1} while the agent speaks, {type:"error", message}
   Messages from Unity: {type:"talk"} toggle, {type:"talk-start"} / {type:"talk-end"} push-to-talk,
                       {type:"stop"}, {type:"restart"} */
function toUnity(msg) {
  try { if (window.vuplex) window.vuplex.postMessage(msg); } catch {}
  try { if (window.parent !== window) window.parent.postMessage({ source: "vr-voice-agent", ...msg }, "*"); } catch {}
}
function fromUnity(data) {
  let m = data; try { if (typeof m === "string") m = JSON.parse(m); } catch { m = { type: data }; }
  if (!m || !m.type) return;
  if (m.type === "talk") onTalkTap();
  else if (m.type === "talk-start") { if (S.state === "speaking" || S.state === "thinking") interrupt(); if (S.state === "idle") listen("hold"); }
  else if (m.type === "talk-end") { if (S.state === "listening") rec.stop(true); }
  else if (m.type === "stop") interrupt();
  else if (m.type === "restart") restart();
  else if (m.type === "start") { if (S.state === "off" && S.agent) start(); }
  else if (m.type === "end") endConversation("unity");
  else if (m.type === "context") S.gameContext = String(m.text || "").slice(0, 1500);
}
function hookVuplex() { if (window.vuplex && !hookVuplex.done) { hookVuplex.done = true; window.vuplex.addEventListener("message", e => fromUnity(e.data)); toUnity({ type: "ready" }); } }
hookVuplex(); window.addEventListener("vuplexready", hookVuplex);
window.addEventListener("message", e => { if (e.source !== window && e.data && e.data.target === "vr-voice-agent") fromUnity(e.data); });

/* ---------------- UI helpers ---------------- */
const LABELS = {
  en: { off: "Not started", idle: "Ready", listening: "Listening", transcribing: "Hearing you…", thinking: "Thinking…", speaking: "Speaking", ended: "Finished" },
  ms: { off: "Belum mula", idle: "Sedia", listening: "Mendengar", transcribing: "Sedang dengar…", thinking: "Sedang fikir…", speaking: "Bercakap", ended: "Selesai" },
};
const ms = () => S.agent && S.agent.language !== "en";
function setState(st, hint) {
  S.state = st;
  $("#status").className = "pill " + st; $("#status").textContent = LABELS[ms() ? "ms" : "en"][st];
  $("#talkBtn").className = "talk " + st;
  $("#talkIcon").textContent = st === "speaking" ? "✋" : st === "thinking" || st === "transcribing" ? "⏳" : "🎤";
  $("#hint").textContent = hint ?? defaultHint();
  toUnity({ type: "state", state: st });
}
function defaultHint() {
  const st = S.state, ms = S.agent && S.agent.language !== "en";
  if (st === "listening") return S.mode === "hold" ? (ms ? "Lepaskan bila selesai" : "Release when you're done") : (ms ? "Bercakap… saya akan berhenti mendengar bila anda diam" : "Speak… I'll stop listening when you pause");
  if (st === "speaking") return ms ? "Tekan untuk mencelah" : "Tap to interrupt";
  if (st === "thinking" || st === "transcribing") return "";
  if (st === "ended") return "";
  if (S.mode === "hold") return ms ? "Tekan dan tahan untuk bercakap" : "Press and hold to talk";
  if (S.mode === "free") return ms ? "Bercakap bila-bila masa" : "Just speak when you're ready";
  return ms ? "Tekan untuk bercakap" : "Tap to talk";
}
function addMsg(cls, text) {
  const el = document.createElement("div");
  el.className = "msg " + cls; el.textContent = text;
  $("#log").append(el); $("#log").scrollTop = $("#log").scrollHeight;
  return el;
}
let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.style.display = "block";
  clearTimeout(toastT); toastT = setTimeout(() => t.style.display = "none", 6000);
  toUnity({ type: "error", message: msg });
}

/* ---------------- audio output ---------------- */
let actx = null;
function audioCtx() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === "suspended") actx.resume();
  return actx;
}

/* Plays sentences in order as they arrive. Server voices are fetched ahead while
   the previous sentence plays; the browser voice is used when no server voice is set
   or a server voice fails. */
class Speaker {
  constructor(agent, signal) {
    this.agent = agent; this.signal = signal;
    this.items = []; this.closed = false; this.spoken = [];
    this.wake = null; this.source = null; this.warned = false;
    signal.addEventListener("abort", () => this.wake && this.wake(), { once: true });
    this.done = this.run();
  }
  useServer() { return S.serverMode && this.agent.voice.provider !== "browser"; }
  enqueue(text) {
    const t = speakable(text); if (!t) return;
    const item = { text: t };
    if (this.useServer()) item.audio = api.tts(t, this.agent.voice.name, this.agent.voice.speed, this.signal, this.agent.voice.provider).catch(e => e);
    this.items.push(item); this.wake && this.wake();
  }
  finish() { this.closed = true; this.wake && this.wake(); }
  async run() {
    let i = 0;
    for (;;) {
      if (this.signal.aborted) return;
      if (i >= this.items.length) {
        if (this.closed) return;
        await new Promise(r => this.wake = r); this.wake = null; continue;
      }
      const it = this.items[i++];
      if (S.state !== "speaking") setState("speaking");
      this.spoken.push(it.text);
      if (it.audio) {
        const buf = await it.audio;
        if (this.signal.aborted) return;
        if (buf instanceof ArrayBuffer) { try { await this.playBuffer(buf); continue; } catch (e) { console.warn("play failed", e); } }
        else if (!this.warned && !(buf && buf.name === "AbortError")) { this.warned = true; toast("Voice server problem, using the browser voice: " + (buf && buf.message)); }
      }
      await this.browserSay(it.text);
    }
  }
  async playBuffer(buf) {
    const ctx = audioCtx();
    const audio = await ctx.decodeAudioData(buf.slice(0));
    if (this.signal.aborted) return;
    const src = ctx.createBufferSource(); src.buffer = audio;
    const an = ctx.createAnalyser(); an.fftSize = 512;
    src.connect(an); an.connect(ctx.destination);
    this.source = src;
    const data = new Float32Array(an.fftSize); let raf;
    const meter = () => { an.getFloatTimeDomainData(data); let s = 0; for (const v of data) s += v * v; toUnity({ type: "level", value: Math.min(1, Math.sqrt(s / data.length) * 4) }); raf = setTimeout(meter, 66); };
    if (window.vuplex || window.parent !== window) meter();
    await new Promise(r => { src.onended = r; this.signal.addEventListener("abort", r, { once: true }); src.start(); });
    clearTimeout(raf); toUnity({ type: "level", value: 0 });
    try { src.stop(); } catch {}
    this.source = null;
  }
  browserSay(text) {
    if (!("speechSynthesis" in window)) return new Promise(r => setTimeout(r, Math.min(8000, 400 + text.length * 55)));
    return new Promise(resolve => {
      const u = new SpeechSynthesisUtterance(text);
      const lang = LANGUAGES[this.agent.language].browserLang;
      const voices = speechSynthesis.getVoices();
      u.voice = voices.find(v => v.name === this.agent.voice.browserVoice) || voices.find(v => v.lang.replace("_", "-").startsWith(lang.slice(0, 2))) || null;
      u.lang = u.voice ? u.voice.lang : lang;
      u.rate = this.agent.voice.speed;
      let fin = false; const end = () => { if (!fin) { fin = true; resolve(); } };
      u.onend = end; u.onerror = end;
      this.signal.addEventListener("abort", () => { speechSynthesis.cancel(); end(); }, { once: true });
      setTimeout(end, 15000 + text.length * 90);
      speechSynthesis.speak(u);
    });
  }
}

/* ---------------- microphone ---------------- */
const rec = {
  stream: null, mr: null, chunks: [], heard: false, timer: null, recog: null,
  async ensureMic() {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't use the microphone here (the page must be on https)");
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const ctx = audioCtx();
    const src = ctx.createMediaStreamSource(this.stream);
    this.an = ctx.createAnalyser(); this.an.fftSize = 1024; src.connect(this.an);
    this.buf = new Float32Array(this.an.fftSize);
    this.floor = 0.01;
    // Raw samples for a WAV file: every speech-to-text service accepts WAV.
    const code = `class R extends AudioWorkletProcessor { process(i) { const c = i[0] && i[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } } registerProcessor("vva-rec", R);`;
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
    const node = new AudioWorkletNode(ctx, "vva-rec");
    const mute = ctx.createGain(); mute.gain.value = 0;
    src.connect(node); node.connect(mute); mute.connect(ctx.destination);
    this.pcm = null;
    node.port.onmessage = e => { if (this.pcm) this.pcm.push(e.data); };
  },
  level() { this.an.getFloatTimeDomainData(this.buf); let s = 0; for (const v of this.buf) s += v * v; return Math.sqrt(s / this.buf.length); },
  /* 16 kHz, 16-bit mono WAV from the recorded samples. */
  wav(chunks, rate) {
    const n = chunks.reduce((t, c) => t + c.length, 0), all = new Float32Array(n);
    let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
    const out = 16000, ratio = rate / out, len = Math.floor(n / ratio);
    const v = new DataView(new ArrayBuffer(44 + len * 2));
    const str = (p, t) => { for (let i = 0; i < t.length; i++) v.setUint8(p + i, t.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + len * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, out, true); v.setUint32(28, out * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, len * 2, true);
    for (let i = 0; i < len; i++) {
      const a = Math.floor(i * ratio), b = Math.min(n, Math.floor((i + 1) * ratio)); let s = 0;
      for (let j = a; j < b; j++) s += all[j];
      const x = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return new Blob([v.buffer], { type: "audio/wav" });
  },
  /* Records one utterance. Resolves with a WAV Blob, or null if nothing was said. */
  record(how) {
    return new Promise(resolve => {
      this.pcm = []; this.heard = false; this.cancelled = false;
      this.finish = (send) => {
        clearInterval(this.timer); this.finish = null;
        const chunks = this.pcm; this.pcm = null;
        resolve(send && this.heard && !this.cancelled ? this.wav(chunks, audioCtx().sampleRate) : null);
      };
      const t0 = performance.now(); let loudMs = 0, quietMs = 0, last = t0;
      const ring = $("#ring");
      this.timer = setInterval(() => {
        const now = performance.now(), dt = now - last; last = now;
        const lv = this.level();
        const thr = Math.max(0.012, this.floor * 2.6);
        if (lv < thr) this.floor = this.floor * 0.95 + lv * 0.05;
        ring.style.transform = `scale(${1 + Math.min(0.25, lv * 3)})`;
        if (lv > thr) { loudMs += dt; quietMs = 0; if (loudMs > 160) this.heard = true; }
        else { quietMs += dt; loudMs = Math.max(0, loudMs - dt / 2); }
        // holding the button is a clear signal: send what was recorded (unless it was a brief tap)
        if (how === "hold") { if (now - t0 > 450) this.heard = true; if (now - t0 > 55000) this.stop(true); return; }
        if (this.heard && quietMs > 1300) this.stop(true);
        else if (!this.heard && now - t0 > 9000) this.stop(false);
        else if (now - t0 > 55000) this.stop(true);   // Azure accepts up to 60 s
      }, 50);
    });
  },
  stop(send) {
    if (this.recog) { if (send) this.recog.stop(); else this.recog.abort(); return; }
    if (!send) this.cancelled = true;
    if (this.finish) this.finish(send);
  },
  /* Test mode on desktop Chrome/Edge/Safari: the browser's own speech recognition. */
  browserRecognize() {
    return new Promise((resolve, reject) => {
      const r = new SR(); this.recog = r;
      r.lang = LANGUAGES[S.agent.language].browserLang; r.interimResults = true; r.continuous = false;
      let final = "";
      r.onresult = e => { final = Array.from(e.results).map(x => x[0].transcript).join(""); $("#hint").textContent = final; };
      r.onerror = e => { this.recog = null; e.error === "no-speech" || e.error === "aborted" ? resolve("") : reject(new Error("Speech recognition: " + e.error)); };
      r.onend = () => { this.recog = null; resolve(final); };
      r.start();
    });
  },
};

/* ---------------- conversation ---------------- */
async function listen(how = S.mode) {
  if (S.state !== "idle" || S.ended) return;
  setState("listening");
  let text = "";
  try {
    if (S.serverMode) {
      await rec.ensureMic();
      const blob = await rec.record(how);
      $("#ring").style.transform = "";
      if (!blob) {
        if (S.ended) return;
        // hands-free: keep listening a couple of times before waiting for a tap
        if (how === "free" || (S.mode === "free" && how !== "hold")) { if (++S.missed < 3) { setState("idle"); return listen("free"); } }
        S.missed = 0;
        setState("idle", ms() ? "Saya tidak dengar apa-apa. Tekan untuk cuba lagi." : "I didn't hear anything. Tap to try again."); return;
      }
      S.missed = 0;
      setState("transcribing");
      text = (await api.stt(blob, S.agent.language, undefined, [S.agent.name, S.agent.sttHint].filter(Boolean).join(", "))).trim();
    } else if (SR) {
      text = (await rec.browserRecognize()).trim();
    } else {
      setState("idle", "This browser has no speech recognition. Type instead, or connect a server.");
      $("#typeRow").classList.remove("hidden"); return;
    }
  } catch (e) {
    $("#ring").style.transform = "";
    setState("idle");
    toast(e.name === "NotAllowedError" ? "Microphone permission was refused. Allow the microphone and try again." : e.message);
    return;
  }
  if (S.ended) return;
  if (!text) { setState("idle", ms() ? "Maaf, saya tidak dapat tangkap. Cuba lagi." : "Sorry, I didn't catch that. Try again."); if (S.mode === "free") setTimeout(() => listen("free"), 1200); return; }
  await turn(text);
}

async function turn(userText) {
  addMsg("user", userText);
  toUnity({ type: "user", text: userText });
  S.messages.push({ role: "user", content: userText });
  const ctrl = new AbortController(); S.turnCtrl = ctrl;
  setState("thinking");
  const sp = new Speaker(S.agent, ctrl.signal);
  const bubble = addMsg("agent", "…");
  let full = "", pend = "", safety = false;
  const ph = phase();
  try {
    if (S.serverMode) {
      const body = { agentId: S.agent.id, messages: S.messages, session: S.session, gameContext: S.gameContext, phase: ph, elapsedMin: elapsedMin() };
      const r = await api.chat(body, (txt, d) => {
        full = txt; bubble.textContent = speakable(txt) || "…"; $("#log").scrollTop = $("#log").scrollHeight;
        pend += d; const [ss, rest] = takeSentences(pend); pend = rest; ss.forEach(s => sp.enqueue(s));
      }, ctrl.signal);
      full = r.text; safety = r.safety;
      if (safety) toUnity({ type: "alert", reason: "safety", text: userText });  // staff should step in
    } else {
      full = testModeReply(S.agent, userText);
      bubble.textContent = full; pend = full;
    }
    if (pend.trim()) sp.enqueue(pend);
    sp.finish();
    await sp.done;
  } catch (e) {
    sp.finish();
    if (ctrl.signal.aborted) { /* interrupted */ }
    else { toast(e.message); bubble.remove(); S.messages.pop(); S.turnCtrl = null; setState("idle"); return; }
  }
  const clean = speakable(full);
  if (ctrl.signal.aborted) {
    const said = sp.spoken.join(" ");
    bubble.innerHTML = esc(said || "") + ' <span class="cut">(interrupted)</span>';
    if (said) S.messages.push({ role: "assistant", content: said + " —" });
    else S.messages.pop();
  } else {
    bubble.textContent = clean;
    S.messages.push({ role: "assistant", content: clean });
    S.lastReply = clean;
    toUnity({ type: "agent", text: clean });
  }
  if (S.turnCtrl === ctrl) S.turnCtrl = null;
  if (safety) { setState("idle"); return; } // let staff step in: no automatic listening
  if (!ctrl.signal.aborted && ph === "final") return endConversation("time");
  if (S.state !== "listening") setState("idle");
  if (!ctrl.signal.aborted && S.mode === "free") setTimeout(() => S.state === "idle" && listen("free"), 350);
}

/* ---------------- time limit and ending ---------------- */
function limitMin() { return LIMIT_OVERRIDE ?? (S.agent ? S.agent.conversation.timeLimitMin : 0); }
function elapsedMin() { return S.startedAt ? (Date.now() - S.startedAt) / 60000 : 0; }
function phase() {
  const L = limitMin(); if (!L) return "normal";
  const e = elapsedMin();
  return e >= L ? "final" : e >= L * 0.8 ? "wrap" : "normal";
}
setInterval(() => { // safety net: end if well over time and nothing is happening
  const L = limitMin();
  if (L && !S.ended && S.startedAt && elapsedMin() > L + 1.5 && (S.state === "idle" || S.state === "listening")) endConversation("time");
}, 5000);

function endConversation(reason) {
  if (S.ended || !S.agent) return;
  S.ended = true;
  if (S.turnCtrl) { S.turnCtrl.abort(); S.turnCtrl = null; }
  try { speechSynthesis.cancel(); } catch {}
  if (S.state === "listening") rec.stop(false);
  setState("ended");
  toUnity({ type: "ended", reason, session: S.session, minutes: Math.round(elapsedMin() * 10) / 10 });
  $("#endTitle").textContent = ms() ? "Terima kasih" : "Thank you";
  $("#endText").textContent = ms() ? "Sesi refleksi ini sudah selesai." : "This reflection is finished.";
  $("#endOv").classList.remove("hidden");
  // Shared clinic headsets: clear the conversation so the next person can't read it.
  setTimeout(() => { $("#log").innerHTML = ""; S.messages = []; S.lastReply = ""; }, 4000);
}

function interrupt() {
  if (S.turnCtrl) { S.turnCtrl.abort(); S.turnCtrl = null; }
  try { speechSynthesis.cancel(); } catch {}
  if (S.state === "listening") rec.stop(false);
  if (S.state !== "off" && S.state !== "ended") setState("idle");
}

async function sayGreeting() {
  const g = S.agent.greeting && S.agent.greeting.trim();
  if (!g) { setState("idle"); if (S.mode === "free") listen("free"); return; }
  const ctrl = new AbortController(); S.turnCtrl = ctrl;
  addMsg("agent", g); S.messages.push({ role: "assistant", content: g }); S.lastReply = g;
  toUnity({ type: "agent", text: g });
  const sp = new Speaker(S.agent, ctrl.signal);
  takeSentences(g + " ", 1)[0].forEach(s => sp.enqueue(s)); sp.finish();
  await sp.done;
  if (S.turnCtrl === ctrl) S.turnCtrl = null;
  if (S.ended) return;
  if (S.state !== "listening") setState("idle");
  if (!ctrl.signal.aborted && S.mode === "free") listen("free");
}

function restart() {
  interrupt();
  S.ended = false; S.startedAt = Date.now(); S.missed = 0;
  $("#endOv").classList.add("hidden");
  S.messages = []; $("#log").innerHTML = "";
  setState("idle");
  addMsg("sys", ms() ? "Perbualan baharu" : "New conversation");
  sayGreeting();
}

function onTalkTap() {
  if (S.state === "off" || S.state === "ended") return;
  if (S.state === "listening") { rec.stop(true); return; }
  if (S.state === "speaking" || S.state === "thinking") { interrupt(); listen(S.mode === "hold" ? "tap" : S.mode); return; }
  if (S.state === "idle") listen(S.mode === "hold" ? "tap" : S.mode);
}
$("#endRestart").onclick = () => restart();

/* ---------------- wiring ---------------- */
const talk = $("#talkBtn");
talk.addEventListener("pointerdown", e => {
  if (S.mode !== "hold") return;
  e.preventDefault(); talk.setPointerCapture?.(e.pointerId);
  if (S.state === "speaking" || S.state === "thinking") interrupt();
  if (S.state === "idle") listen("hold");
});
const holdEnd = () => { if (S.mode === "hold" && S.state === "listening") rec.stop(true); };
talk.addEventListener("pointerup", holdEnd); talk.addEventListener("pointercancel", holdEnd);
talk.addEventListener("click", () => { if (S.mode !== "hold") onTalkTap(); });
talk.addEventListener("contextmenu", e => e.preventDefault());
$("#stopBtn").onclick = interrupt;
$("#replayBtn").onclick = async () => {
  if (!S.lastReply || S.state === "off") return;
  interrupt();
  const ctrl = new AbortController(); S.turnCtrl = ctrl;
  const sp = new Speaker(S.agent, ctrl.signal);
  takeSentences(S.lastReply + " ", 1)[0].forEach(s => sp.enqueue(s)); sp.finish();
  await sp.done; if (S.turnCtrl === ctrl) S.turnCtrl = null; if (S.state === "speaking") setState("idle");
};
$("#restartBtn").onclick = () => S.agent && S.state !== "off" && (S.ended || confirm(ms() ? "Mula semula perbualan?" : "Start the conversation over?")) && restart();
$("#kbBtn").onclick = () => { $("#typeRow").classList.toggle("hidden"); $("#typeIn").focus(); };
const sendTyped = () => {
  const v = $("#typeIn").value.trim(); if (!v || S.state === "off") return;
  $("#typeIn").value = ""; interrupt(); turn(v);
};
$("#typeSend").onclick = sendTyped;
$("#typeIn").addEventListener("keydown", e => { if (e.key === "Enter") sendTyped(); });
function renderModes() {
  $$("#modes button").forEach(b => b.setAttribute("aria-pressed", b.dataset.mode === S.mode));
  if (S.state === "idle" || S.state === "off") $("#hint").textContent = S.state === "off" ? "" : defaultHint();
}
$$("#modes button").forEach(b => b.onclick = () => { S.mode = b.dataset.mode; localStorage.setItem("vva.mode", S.mode); renderModes(); });
document.addEventListener("keydown", e => { // space bar = push to talk, for testing on a computer
  if (e.code !== "Space" || e.repeat || e.target.tagName === "INPUT") return;
  e.preventDefault(); if (S.state === "speaking" || S.state === "thinking") interrupt(); if (S.state === "idle") listen("hold");
});
document.addEventListener("keyup", e => { if (e.code === "Space" && e.target.tagName !== "INPUT" && S.state === "listening") rec.stop(true); });

$("#setBtn").onclick = () => { const s = getSettings(); $("#sServer").value = params.get("server") || s.server; $("#sKey").value = params.get("key") || s.accessKey; $("#setOv").classList.remove("hidden"); };
$("#sCancel").onclick = () => $("#setOv").classList.add("hidden");
$("#sSave").onclick = () => {
  saveSettings({ ...getSettings(), server: $("#sServer").value.trim(), accessKey: $("#sKey").value.trim() });
  const u = new URL(location.href); u.searchParams.delete("server"); u.searchParams.delete("key"); location.href = u.toString();
};

/* ---------------- start ---------------- */
function showAgent(a) {
  S.agent = a;
  document.title = a.name || "Voice agent";
  document.documentElement.lang = a.language === "ms" ? "ms" : "en";
  $("#name").textContent = a.name || "Voice agent";
  const ms = a.language !== "en";
  const sess = a.session ? `${ms ? "Sesi" : "Session"} ${a.session}${a.sessionTitle ? ": " + a.sessionTitle : ""}` : "";
  $("#role").textContent = sess || a.role || "";
  $("#startBody").innerHTML = `<h2>${esc(a.name || "Voice agent")}</h2><p>${esc(sess || a.role || "")}</p>
    ${S.serverMode ? "" : `<p>⚠️ ${ms ? "Mod ujian: tiada pelayan, jadi tiada AI." : "Test mode: no server is connected, so replies come straight from the knowledge bank, not the AI."}</p>`}
    <button class="big" id="goBtn">${ms ? "Mula perbualan" : "Start conversation"}</button>`;
  $("#goBtn").onclick = start;
  if (params.get("autostart") === "1") start();
}
async function start() {
  if (S.startedAt) return;
  S.startedAt = Date.now();
  audioCtx();
  if (S.serverMode) { try { await rec.ensureMic(); } catch (e) { toast(e.name === "NotAllowedError" ? "Microphone permission was refused. You can still type." : e.message); } }
  $("#startOv").classList.add("hidden");
  setState("idle"); renderModes();
  sayGreeting();
}
function chooser(list, note) {
  $("#startBody").innerHTML = `<h2>Choose who to talk to</h2>${note ? `<p>${note}</p>` : ""}` +
    (list.length ? list.map(a => `<button class="agentBtn" data-id="${esc(a.id)}">${esc(a.name || a.id)}<small>${esc(a.role || "")}</small></button>`).join("")
      : `<p>No agents yet. Make one in the <a href="builder.html" style="color:var(--accent)">builder</a>.</p>`);
  $$(".agentBtn").forEach(b => b.onclick = () => { const u = new URL(location.href); u.searchParams.set("agent", b.dataset.id); location.href = u.toString(); });
}
async function boot() {
  renderModes();
  const id = params.get("agent");
  try {
    if (serverUrl()) {
      S.serverMode = true;
      if (!id) return chooser(await api.listAgents());
      showAgent(normalizeAgent(await api.getAgent(id, false, S.session)));
    } else {
      S.serverMode = false;
      const list = await local.list();
      if (!id) return chooser(list, "Test mode: these agents are saved in this browser. Connect a server in ⚙️ Settings to use the AI.");
      const a = await local.get(id);
      if (!a) return chooser(list, `No agent "${esc(id)}" in this browser.`);
      const n = S.session >= 1 && S.session <= a.sessions.length ? S.session : 0;
      if (n) { a.session = n; a.sessionTitle = a.sessions[n - 1].title; if (a.sessions[n - 1].greeting.trim()) a.greeting = a.sessions[n - 1].greeting; }
      showAgent(a);
    }
  } catch (e) {
    $("#startBody").innerHTML = `<h2>Can't reach the server</h2><p>${esc(serverUrl())}<br>${esc(e.message)}</p><button class="big" id="openSet">Settings</button>`;
    $("#openSet").onclick = () => $("#setBtn").click();
  }
}
boot();
