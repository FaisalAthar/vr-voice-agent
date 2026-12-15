/* Shared browser code: settings, the server API, and local (this-browser) storage. */
import { normalizeAgent, chunkKnowledge, tokenize } from "../shared/agent.js";

const params = new URLSearchParams(location.search);
const SKEY = "vva.settings";

/* Pages served by the agent server itself use it automatically.
   Pages on GitHub Pages (or opened as files) need a server address in Settings. */
const sameOrigin = /^https?:$/.test(location.protocol) && !/\.github\.io$/i.test(location.hostname) ? location.origin : "";

export function getSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(SKEY) || "{}"); } catch {}
  return { server: "", accessKey: "", adminKey: "", ...s };
}
export function saveSettings(s) { localStorage.setItem(SKEY, JSON.stringify(s)); }

/* URL parameters win over saved settings: ?server=...&key=... */
export function serverUrl() {
  const s = getSettings();
  const v = params.get("server") ?? s.server ?? "";
  if (v === "local") return "";
  return (v || sameOrigin).replace(/\/+$/, "");
}
function headers(extra = {}) {
  const s = getSettings();
  const h = { ...extra };
  const ak = params.get("key") || s.accessKey; if (ak) h["X-Access-Key"] = ak;
  if (s.adminKey) h["X-Admin-Key"] = s.adminKey;
  return h;
}
async function req(path, opts = {}) {
  const base = serverUrl();
  if (!base) throw new Error("No server set");
  const r = await fetch(base + path, { ...opts, headers: headers(opts.headers) });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error || msg; } catch {}
    const e = new Error(msg); e.status = r.status; throw e;
  }
  return r;
}

export const api = {
  hasServer: () => !!serverUrl(),
  health: async () => (await req("/api/health", { signal: AbortSignal.timeout(6000) })).json(),
  listAgents: async () => (await req("/api/agents")).json(),
  getAgent: async (id, full = false, session = 0) => (await req(`/api/agents/${encodeURIComponent(id)}?${full ? "full=1" : `session=${Number(session) || 0}`}`)).json(),
  saveAgent: async (a) => (await req(`/api/agents/${encodeURIComponent(a.id)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(a) })).json(),
  deleteAgent: async (id) => (await req(`/api/agents/${encodeURIComponent(id)}`, { method: "DELETE" })).json(),

  /* Streams the reply. onText(fullTextSoFar, delta). Returns { text, used }. */
  async chat(body, onText, signal) {
    const r = await req("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    let used = [];
    try { used = JSON.parse(decodeURIComponent(r.headers.get("X-Knowledge-Used") || "%5B%5D")); } catch {}
    const reader = r.body.getReader(); const dec = new TextDecoder(); let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const d = dec.decode(value, { stream: true });
      text += d; onText && onText(text, d);
    }
    return { text, used, safety: r.headers.get("X-Safety") === "1" };
  },
  async stt(blob, agentLanguage, signal, hint = "") {
    const q = new URLSearchParams({ agentLanguage });
    const l = { en: "en", ms: "ms" }[agentLanguage]; if (l) q.set("language", l);
    if (hint) q.set("prompt", hint);
    const r = await req(`/api/stt?${q}`, { method: "POST", headers: { "Content-Type": blob.type || "audio/webm" }, body: blob, signal });
    return (await r.json()).text || "";
  },
  async tts(text, voice, speed, signal, provider = "server") {
    const r = await req("/api/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, voice, speed, provider }), signal });
    return r.arrayBuffer();
  },
};

/* ---------------- this-browser storage (IndexedDB), for use without a server ---------------- */
function db() {
  return new Promise((res, rej) => {
    const o = indexedDB.open("vva", 1);
    o.onupgradeneeded = () => o.result.createObjectStore("agents", { keyPath: "id" });
    o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction("agents", mode); const st = t.objectStore("agents");
    const r = fn(st); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error);
  });
}
export const local = {
  list: async () => ((await tx("readonly", s => s.getAll())) || []).map(normalizeAgent).sort((a, b) => String(b.updated).localeCompare(String(a.updated))),
  get: async (id) => { const a = await tx("readonly", s => s.get(id)); return a ? normalizeAgent(a) : null; },
  save: async (a) => tx("readwrite", s => s.put({ ...a, updated: new Date().toISOString() })),
  remove: async (id) => tx("readwrite", s => s.delete(id)),
};

/* Without a chat model, test mode answers with the knowledge passage that best matches. */
export function testModeReply(agent, question) {
  const ms = agent.language === "ms";
  const tag = ms ? "(Mod ujian, tiada AI.) " : "(Test mode, no AI.) ";
  const q = new Set(tokenize(question));
  if (!q.size) return ms ? "Boleh ulang sekali lagi?" : "Could you say that again?";
  let best = null, bestScore = 0;
  for (const c of chunkKnowledge(agent.knowledge, 400)) {
    const score = new Set(c.tokens.filter(t => q.has(t))).size;
    if (score > bestScore) { best = c; bestScore = score; }
  }
  if (!best) return tag + (ms ? "Saya tidak jumpa itu dalam pengetahuan saya." : "I couldn't find that in my knowledge bank.");
  return tag + (best.text.match(/[^.!?]+[.!?]+/g) || [best.text]).slice(0, 2).join(" ").trim();
}

export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export { params };

/* Where the pages live, for building headset links. */
export function pagesBase() { return location.href.replace(/[?#].*$/, "").replace(/[^/]*$/, ""); }
