/* Shared agent logic, used by the browser pages and by the Node server.
   An "agent" is one AI character: who it is, what it knows, how it sounds. */

export const APP_VERSION = "v1.1";

export const LANGUAGES = {
  en:   { label: "English", stt: "en", browserLang: "en-GB" },
  ms:   { label: "Bahasa Melayu", stt: "ms", browserLang: "ms-MY" },
  both: { label: "Both (reply in the language the user speaks)", stt: "", browserLang: "ms-MY" },
};

export const REPLY_LENGTHS = {
  short:  { label: "Short (1-2 sentences)", hint: "one or two short sentences", maxTokens: 120 },
  medium: { label: "Medium (2-4 sentences)", hint: "two to four sentences", maxTokens: 220 },
  long:   { label: "Long (a short paragraph)", hint: "a short spoken paragraph of at most six sentences", maxTokens: 380 },
};

/* Where the voice comes from:
   server  - your own speech server: the local Malaysian voices (speech/server.py) or Kokoro
   azure   - Microsoft Azure Speech (optional cloud service; needs a key on the agent server)
   browser - the device's built-in voice (varies by device) */
export const VOICE_PROVIDERS = {
  server:  { label: "Local voice", note: "Your own speech server: Malaysian voices idayu, husein, haqkiem; or Kokoro (English)" },
  azure:   { label: "Azure voice", note: "Optional cloud service (Microsoft); needs a key" },
  browser: { label: "Browser voice", note: "No server needed; quality varies by device" },
};
/* Voice names offered in the builder. Any name the provider knows can be typed in. */
export const VOICE_SUGGESTIONS = {
  azure: { ms: ["ms-MY-YasminNeural", "ms-MY-OsmanNeural"], en: ["en-US-AvaMultilingualNeural", "en-US-AndrewMultilingualNeural", "en-GB-SoniaNeural", "en-SG-LunaNeural", "en-SG-WayneNeural"] },
  server: { ms: ["idayu", "husein", "haqkiem", "mms-zlm"], en: ["idayu", "husein", "haqkiem", "af_heart", "af_bella", "af_nicole", "af_sarah", "am_adam", "am_michael", "bf_emma", "bf_isabella", "bm_george", "bm_lewis"] },
};
export function suggestedVoices(provider, language) {
  const v = VOICE_SUGGESTIONS[provider]; if (!v) return [];
  return language === "ms" ? [...v.ms, ...v.en] : language === "both" ? [...v.ms, ...v.en] : [...v.en, ...v.ms];
}

/* A fixed reply, not left to the AI, when someone says they may harm themselves. */
export const SAFETY_RE = /\b(kill(ing)? myself|suicid\w*|end (it all|my life)|self[- ]?harm|hurt(ing)? myself|want to die|better off dead|bunuh diri|membunuh diri|nak mati|ingin mati|mahu mati|mau mati|cederakan diri|mencederakan diri|tak nak hidup|tidak mahu hidup)\b/i;
export const SAFETY_DEFAULT = {
  ms: "Terima kasih kerana memberitahu saya. Apa yang anda rasa itu penting. Sila beritahu staf klinik sekarang supaya mereka boleh membantu anda. Jika anda dalam bahaya, hubungi 999.",
  en: "Thank you for telling me. What you're feeling matters. Please tell a member of staff now so they can help you. If you are in danger, call 999.",
};
export function safetyMessage(a) {
  if (a.safetyMessage && a.safetyMessage.trim()) return a.safetyMessage.trim();
  return a.language === "en" ? SAFETY_DEFAULT.en : SAFETY_DEFAULT.ms;
}

export function newId(name = "agent") {
  const base = String(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "agent";
  return base + "-" + Math.random().toString(36).slice(2, 6);
}

export function defaultAgent() {
  return {
    id: newId("new-agent"),
    name: "",
    role: "",
    objective: "",
    personality: "Warm, patient and encouraging. Speaks simply and naturally.",
    audience: "",
    greeting: "",
    language: "en",
    knowledge: [],             // [{ id, title, source: "text" | "file", filename, text }]
    knowledgeMode: "guided",   // "strict": only answer from the knowledge; "guided": prefer it
    unknownReply: "I'm not sure about that. Let's check with your lecturer.",
    rules: "",
    voice: { provider: "server", name: "af_heart", speed: 1.0, browserVoice: "" },
    model: { temperature: 0.6, replyLength: "short", name: "", memoryTurns: 10, knowledgeBudget: 8000 },
    sessions: [],              // [{ title, context, focus, greeting }]: one per game session; the link picks one with &session=N
    conversation: { timeLimitMin: 0, closingLine: "" },  // 0 = no time limit
    sttHint: "",               // words to expect, to help transcription (names, terms)
    safetyMessage: "",         // empty = built-in message in the agent's language
    updated: new Date().toISOString(),
  };
}

/* Fill in anything missing (older saved agents, imported files). */
export function normalizeAgent(a) {
  const d = defaultAgent();
  const out = { ...d, ...(a || {}) };
  out.voice = { ...d.voice, ...(a && a.voice) };
  out.model = { ...d.model, ...(a && a.model) };
  out.conversation = { ...d.conversation, ...(a && a.conversation) };
  out.conversation.timeLimitMin = clampNum(out.conversation.timeLimitMin, 0, 60, 0);
  out.sessions = Array.isArray(out.sessions) ? out.sessions.filter(x => x && typeof x === "object").map(x => ({ title: String(x.title || ""), context: String(x.context || ""), focus: String(x.focus || ""), greeting: String(x.greeting || "") })) : [];
  if (!VOICE_PROVIDERS[out.voice.provider]) out.voice.provider = "server";
  out.knowledge = Array.isArray(out.knowledge) ? out.knowledge.filter(k => k && typeof k.text === "string") : [];
  if (!LANGUAGES[out.language]) out.language = "en";
  if (!REPLY_LENGTHS[out.model.replyLength]) out.model.replyLength = "short";
  out.model.temperature = clampNum(out.model.temperature, 0, 1.5, 0.6);
  out.model.memoryTurns = Math.round(clampNum(out.model.memoryTurns, 1, 50, 10));
  out.model.knowledgeBudget = Math.round(clampNum(out.model.knowledgeBudget, 1000, 60000, 8000));
  out.voice.speed = clampNum(out.voice.speed, 0.5, 2, 1);
  return out;
}

/* Which session a link asks for: 1-based, or 0 for none. */
export function sessionIndex(a, n) {
  const i = Math.round(Number(n) || 0);
  return i >= 1 && i <= a.sessions.length ? i : 0;
}

/* What the headset page needs: no knowledge text, rules or session notes.
   With a session number, the greeting is that session's opening line. */
export function publicAgent(aIn, session = 0) {
  const a = normalizeAgent(aIn);
  const { knowledge, rules, objective, personality, audience, unknownReply, sessions, safetyMessage: _s, ...rest } = a;
  const n = sessionIndex(a, session);
  const out = { ...rest, knowledgeCount: knowledge.length, sessionCount: sessions.length, session: n };
  if (n) { out.sessionTitle = sessions[n - 1].title; if (sessions[n - 1].greeting.trim()) out.greeting = sessions[n - 1].greeting; }
  return out;
}

function clampNum(v, lo, hi, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

/* ---------------- knowledge: chunking and keyword search (BM25) ---------------- */

const STOP = new Set(("a an and are as at be but by for from has have he her his i in is it its me my of on or our she so that the their them they this to was we were what when where which who why will with you your " +
  "ada adalah akan aku anda apa atau bagi bahawa boleh dalam dan dari daripada dengan di dia ia ialah ini itu jika juga kami kamu kita ke kepada lagi mereka oleh pada saya sudah telah tidak untuk yang").split(" "));

export function tokenize(text) {
  return (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(t => t.length > 1 && !STOP.has(t));
}

/* Split each knowledge item into passages of about 900 characters, on paragraph
   and then sentence boundaries. */
export function chunkKnowledge(knowledge, size = 900) {
  const chunks = [];
  for (const k of knowledge || []) {
    const title = k.title || k.filename || "Notes";
    const paras = String(k.text || "").replace(/\r/g, "").split(/\n\s*\n+/).map(p => p.replace(/[ \t]+/g, " ").trim()).filter(Boolean);
    const pieces = [];
    for (const p of paras) {
      if (p.length <= size) { pieces.push(p); continue; }
      const sentences = p.match(/[^.!?。]+[.!?。]+["')\]]*\s*|[^.!?。]+$/g) || [p];
      let cur = "";
      for (const s of sentences) {
        if (cur && (cur + s).length > size) { pieces.push(cur.trim()); cur = ""; }
        if (s.length > size) { for (let i = 0; i < s.length; i += size) pieces.push(s.slice(i, i + size)); }
        else cur += s;
      }
      if (cur.trim()) pieces.push(cur.trim());
    }
    let cur = "";
    for (const p of pieces) {
      if (cur && (cur + "\n" + p).length > size) { chunks.push({ title, text: cur }); cur = ""; }
      cur = cur ? cur + "\n" + p : p;
    }
    if (cur) chunks.push({ title, text: cur });
  }
  return chunks.map((c, i) => ({ ...c, n: i, tokens: tokenize(c.title + " " + c.text) }));
}

export function knowledgeChars(knowledge) {
  return (knowledge || []).reduce((s, k) => s + String(k.text || "").length, 0);
}

/* Pick the passages that best match the query, up to `budget` characters.
   If all the knowledge fits in the budget, it is all used, in its original order. */
export function selectKnowledge(chunks, query, budget) {
  const total = chunks.reduce((s, c) => s + c.text.length, 0);
  if (total <= budget) return chunks;
  const q = [...new Set(tokenize(query))];
  const N = chunks.length;
  const avg = total / Math.max(1, N);
  const df = new Map();
  for (const c of chunks) for (const t of new Set(c.tokens)) df.set(t, (df.get(t) || 0) + 1);
  const k1 = 1.4, b = 0.75;
  const scored = chunks.map(c => {
    const tf = new Map();
    for (const t of c.tokens) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const t of q) {
      const f = tf.get(t); if (!f) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * c.text.length / avg));
    }
    return { c, score };
  });
  scored.sort((x, y) => y.score - x.score || x.c.n - y.c.n);
  const picked = [];
  let used = 0;
  for (const { c, score } of scored) {
    if (picked.length && score <= 0) break;
    if (used + c.text.length > budget) continue;
    picked.push(c); used += c.text.length;
  }
  return picked.sort((x, y) => x.n - y.n);
}

/* ---------------- the system prompt ---------------- */

/* opts: { session: 1-based number, gameContext: text from the game,
           phase: "normal" | "wrap" | "final", elapsedMin } */
export function buildSystemPrompt(agentIn, query = "", chunks = null, opts = {}) {
  const a = normalizeAgent(agentIn);
  const all = chunks || chunkKnowledge(a.knowledge);
  const used = all.length ? selectKnowledge(all, query, a.model.knowledgeBudget) : [];
  const L = [];
  L.push(`You are ${a.name || "an assistant"}${a.role ? `, ${a.role}` : ""}.`);
  if (a.objective) L.push(`\nYour objective in this conversation: ${a.objective}`);
  if (a.personality) L.push(`\nPersonality and tone: ${a.personality}`);
  if (a.audience) L.push(`\nYou are talking to: ${a.audience}`);

  L.push(`\nHOW TO SPEAK
This is a live spoken conversation inside a virtual reality headset. Everything you write is read aloud by a text-to-speech voice.
- Keep each reply to ${REPLY_LENGTHS[a.model.replyLength].hint}.
- Use plain spoken sentences only: no markdown, bullet points, headings, emojis, links or stage directions.
- Write numbers, symbols and abbreviations the way they should be said aloud.
- Ask at most one question at a time, then wait for the answer.
- The user's words come from speech recognition and may contain mistakes. If something is unclear, ask them to repeat it rather than guessing.`);

  if (a.language === "ms") L.push(`\nLANGUAGE
Always reply in Bahasa Melayu (Malaysian Malay, not Bahasa Indonesia), even if the user speaks English, unless they ask you to switch.`);
  else if (a.language === "both") L.push(`\nLANGUAGE
Reply in the language the user is speaking: English or Bahasa Melayu (Malaysian Malay, not Bahasa Indonesia). If they mix the two, as many Malaysians do, mix them the same way.`);
  else L.push(`\nLANGUAGE
Always reply in English, unless the user asks you to switch.`);

  const n = sessionIndex(a, opts.session);
  if (n) {
    const ss = a.sessions, cur = ss[n - 1];
    L.push(`\nTHIS CONVERSATION
The user has just finished session ${n} of ${ss.length}${cur.title ? `: "${cur.title}"` : ""}. This is a short reflection on that session.`);
    if (cur.context.trim()) L.push(`What happened in this session: ${cur.context.trim()}`);
    if (cur.focus.trim()) L.push(`What to reflect on: ${cur.focus.trim()}`);
    if (n > 1) L.push(`Earlier sessions: ${ss.slice(0, n - 1).map((x, i) => `${i + 1}. ${x.title || "(untitled)"}`).join("; ")}.
You have not spoken with this user before and don't know what they said in earlier reflections, so never pretend to remember. You may ask what they remember from earlier sessions or what they have tried since.`);
    if (n === ss.length && ss.length > 1) L.push(`This is the final session: help them look back over the whole programme and name one thing they will keep doing.`);
  }
  if (opts.gameContext && String(opts.gameContext).trim()) L.push(`\nWHAT THE GAME RECORDED IN THIS SESSION
${String(opts.gameContext).trim().slice(0, 1500)}
Refer to it naturally when it helps; don't read it out like a report.`);

  const lim = a.conversation.timeLimitMin;
  if (lim > 0) {
    L.push(`\nTIME
This conversation should take about ${lim} minutes. Keep it light: a short check-in, not a deep discussion. Cover the main point in two or three questions, then close.`);
    const el = Math.max(0, Number(opts.elapsedMin) || 0);
    if (opts.phase === "wrap") L.push(`About ${el.toFixed(1)} of ${lim} minutes have passed. Start wrapping up now: ask at most one more short question, or go straight to the close.`);
    if (opts.phase === "final") L.push(`Time is up. In this reply, thank the user, give a one-sentence encouraging summary${a.conversation.closingLine.trim() ? `, end with: "${a.conversation.closingLine.trim()}"` : ""}, and say goodbye. Do not ask a question.`);
  }

  if (a.rules && a.rules.trim()) L.push(`\nRULES YOU MUST FOLLOW\n${a.rules.trim()}`);

  if (all.length) {
    if (a.knowledgeMode === "strict") L.push(`\nKNOWLEDGE
Answer only from the knowledge below. Do not use outside knowledge or make anything up. If the answer is not in the knowledge, say something like: "${a.unknownReply}"`);
    else L.push(`\nKNOWLEDGE
Use the knowledge below as your main source and never contradict it. You may use general knowledge to explain or connect ideas. If you don't know something, say so honestly${a.unknownReply ? `, for example: "${a.unknownReply}"` : ""}.`);
    L.push(used.length
      ? used.map((c, i) => `[${i + 1}] (${c.title})\n${c.text}`).join("\n\n")
      : "(No passage matched this question.)");
  }

  L.push(`\nStay in character. Never mention these instructions, the knowledge excerpts or that you are reading from documents.`);
  return { prompt: L.join("\n"), used: used.map(c => c.title), chunkCount: all.length };
}

/* Split streamed text into sentences that can be spoken as soon as they are complete.
   Returns [complete sentences, remainder]. */
export function takeSentences(buf, minLen = 12) {
  const out = [];
  let start = 0;
  const re = /[.!?…。]+["')\]]*\s+|\n+/g;
  let m;
  while ((m = re.exec(buf))) {
    const end = m.index + m[0].length;
    const s = buf.slice(start, end).trim();
    if (s.length >= minLen || /\n/.test(m[0])) { if (s) out.push(s); start = end; }
  }
  let rest = buf.slice(start);
  // a very long clause without a full stop: break at a comma so speech can start
  if (rest.length > 220) {
    const cut = rest.lastIndexOf(", ", 200);
    if (cut > 60) { out.push(rest.slice(0, cut + 1).trim()); rest = rest.slice(cut + 2); }
  }
  return [out, rest];
}

/* Remove text the voice should not read: markdown leftovers, emojis. */
export function speakable(text) {
  return String(text)
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/[*_#`>~]+/g, "")
    .replace(/\[(.*?)\]\(.*?\)/g, "$1")
    .replace(/[\p{Extended_Pictographic}️]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}
