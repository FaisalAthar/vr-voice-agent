#!/usr/bin/env node
/* VR Voice Agent server.
   - Stores agents (made in builder.html) as JSON files.
   - Turns speech into text, asks the chat model, turns the reply into speech,
     by calling your own OpenAI-compatible model servers (Lemonade, LM Studio,
     llama.cpp, a Whisper server, a Kokoro server ...).
   - Serves the web pages too, so one address is enough for the headsets.
   No npm packages needed: Node 18 or newer. */

import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeAgent, publicAgent, chunkKnowledge, buildSystemPrompt, APP_VERSION } from "../shared/agent.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/* ---------------- config ---------------- */
function loadConfig() {
  let file = {};
  const p = process.env.CONFIG || path.join(ROOT, "server", "config.json");
  if (fs.existsSync(p)) file = JSON.parse(fs.readFileSync(p, "utf8"));
  const env = process.env;
  const c = {
    port: Number(env.PORT || file.port || 8787),
    host: env.HOST || file.host || "0.0.0.0",
    dataDir: path.resolve(ROOT, env.DATA_DIR || file.dataDir || "data"),
    accessKey: env.ACCESS_KEY ?? file.accessKey ?? "",
    adminKey: env.ADMIN_KEY ?? file.adminKey ?? "",
    tls: { key: env.TLS_KEY || file.tls?.key || "", cert: env.TLS_CERT || file.tls?.cert || "" },
    llm: { url: env.LLM_URL || file.llm?.url || "", model: env.LLM_MODEL || file.llm?.model || "", apiKey: env.LLM_API_KEY || file.llm?.apiKey || "" },
    stt: { url: env.STT_URL || file.stt?.url || "", model: env.STT_MODEL || file.stt?.model || "whisper-1", apiKey: env.STT_API_KEY || file.stt?.apiKey || "" },
    tts: { url: env.TTS_URL || file.tts?.url || "", model: env.TTS_MODEL || file.tts?.model || "kokoro", apiKey: env.TTS_API_KEY || file.tts?.apiKey || "", format: file.tts?.format || "mp3" },
    extraHeaders: file.extraHeaders || {},
  };
  return c;
}
const C = loadConfig();
const AGENTS = path.join(C.dataDir, "agents");
fs.mkdirSync(AGENTS, { recursive: true });

/* First run: copy the example agents so there is something to try. */
if (!fs.readdirSync(AGENTS).some(f => f.endsWith(".json"))) {
  const ex = path.join(ROOT, "examples", "agents");
  if (fs.existsSync(ex)) for (const f of fs.readdirSync(ex)) if (f.endsWith(".json")) fs.copyFileSync(path.join(ex, f), path.join(AGENTS, f));
}

/* ---------------- helpers ---------------- */
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const agentFile = id => path.join(AGENTS, id + ".json");

function cors(req, res) {
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin || "*");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Access-Key, X-Admin-Key");
  res.setHeader("Access-Control-Expose-Headers", "X-Knowledge-Used");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
}
function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function readBody(req, limit) {
  const parts = []; let size = 0;
  for await (const ch of req) {
    size += ch.length;
    if (size > limit) throw new HttpError(413, `Too large (limit ${Math.round(limit / 1e6)} MB)`);
    parts.push(ch);
  }
  return Buffer.concat(parts);
}
async function readJSON(req, limit = 30e6) {
  const b = await readBody(req, limit);
  try { return JSON.parse(b.toString("utf8") || "{}"); } catch { throw new HttpError(400, "Body is not valid JSON"); }
}
/* Keys: the access key lets a headset talk; the admin key lets the builder edit agents.
   An empty key means that check is off. The admin key also works as an access key. */
function canUse(req) {
  return !C.accessKey || req.headers["x-access-key"] === C.accessKey || (!!C.adminKey && req.headers["x-admin-key"] === C.adminKey);
}
function canEdit(req) { return !C.adminKey || req.headers["x-admin-key"] === C.adminKey; }
function needUse(req) { if (!canUse(req)) throw new HttpError(401, "Wrong or missing access key"); }
function needEdit(req) { if (!canEdit(req)) throw new HttpError(401, "Wrong or missing admin key"); }

function upstreamHeaders(apiKey, extra = {}) {
  return { ...C.extraHeaders, ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), ...extra };
}

/* Agents are cached with their knowledge already split into passages. */
const cache = new Map();
async function loadAgent(id) {
  if (!ID_RE.test(id)) throw new HttpError(400, "Bad agent id");
  let stat;
  try { stat = await fsp.stat(agentFile(id)); } catch { throw new HttpError(404, `No agent called "${id}"`); }
  const hit = cache.get(id);
  if (hit && hit.mtime === stat.mtimeMs) return hit;
  const agent = normalizeAgent(JSON.parse(await fsp.readFile(agentFile(id), "utf8")));
  const entry = { agent, chunks: chunkKnowledge(agent.knowledge), mtime: stat.mtimeMs };
  cache.set(id, entry);
  return entry;
}

/* Small speech models sometimes "hear" these in silence or noise. */
const HALLUCINATIONS = /^(thank you\.?|thanks for watching!?|thank you for watching\.?|you|bye\.?|terima kasih\.?|\.+|subtitles by .*|\[.*\]|\(.*\))$/i;

/* ---------------- routes ---------------- */
async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = p.match(/^\/api\/agents\/([^/]+)$/);

  if (p === "/api/health" && req.method === "GET") {
    return json(res, 200, {
      ok: true, app: "vr-voice-agent", version: APP_VERSION,
      llm: { configured: !!C.llm.url, model: C.llm.model },
      stt: { configured: !!C.stt.url, model: C.stt.model },
      tts: { configured: !!C.tts.url, model: C.tts.model },
      keys: { access: !!C.accessKey, admin: !!C.adminKey },
      access: canUse(req), admin: canEdit(req),
    });
  }

  if (p === "/api/agents" && req.method === "GET") {
    needUse(req);
    const files = (await fsp.readdir(AGENTS)).filter(f => f.endsWith(".json"));
    const list = [];
    for (const f of files) {
      try { const { agent } = await loadAgent(f.slice(0, -5)); list.push({ id: agent.id, name: agent.name, role: agent.role, language: agent.language, updated: agent.updated, knowledgeCount: agent.knowledge.length }); }
      catch (e) { console.warn("Skipping", f, e.message); }
    }
    list.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
    return json(res, 200, list);
  }

  if (m && req.method === "GET") {
    needUse(req);
    const { agent } = await loadAgent(m[1]);
    if (url.searchParams.get("full") === "1") { needEdit(req); return json(res, 200, agent); }
    return json(res, 200, publicAgent(agent));
  }

  if (m && req.method === "PUT") {
    needEdit(req);
    const id = m[1];
    if (!ID_RE.test(id)) throw new HttpError(400, "Agent id: use lowercase letters, numbers and dashes");
    const agent = normalizeAgent({ ...(await readJSON(req)), id, updated: new Date().toISOString() });
    const tmp = agentFile(id) + ".tmp";
    await fsp.writeFile(tmp, JSON.stringify(agent, null, 2));
    await fsp.rename(tmp, agentFile(id));
    cache.delete(id);
    return json(res, 200, { ok: true, id, updated: agent.updated });
  }

  if (m && req.method === "DELETE") {
    needEdit(req);
    if (!ID_RE.test(m[1])) throw new HttpError(400, "Bad agent id");
    await fsp.rm(agentFile(m[1]), { force: true });
    cache.delete(m[1]);
    return json(res, 200, { ok: true });
  }

  if (p === "/api/chat" && req.method === "POST") return chat(req, res);
  if (p === "/api/stt" && req.method === "POST") return stt(req, res, url);
  if (p === "/api/tts" && req.method === "POST") return tts(req, res);

  throw new HttpError(404, "Not found");
}

/* Chat: builds the system prompt (with the knowledge passages that match the
   latest question), calls the chat model with streaming, and streams back plain text. */
async function chat(req, res) {
  needUse(req);
  if (!C.llm.url) throw new HttpError(503, "No chat model configured on the server (llm.url)");
  const body = await readJSON(req);
  let agent, chunks;
  if (body.agent) { needEdit(req); agent = normalizeAgent(body.agent); chunks = chunkKnowledge(agent.knowledge); } // unsaved draft from the builder
  else ({ agent, chunks } = await loadAgent(String(body.agentId || "")));

  const history = (Array.isArray(body.messages) ? body.messages : [])
    .filter(x => x && (x.role === "user" || x.role === "assistant") && typeof x.content === "string")
    .slice(-agent.model.memoryTurns * 2)
    .map(x => ({ role: x.role, content: x.content.slice(0, 4000) }));
  const userTurns = history.filter(x => x.role === "user").map(x => x.content);
  const query = userTurns.slice(-2).join(" ");
  const { prompt, used } = buildSystemPrompt(agent, query, chunks);
  const messages = [{ role: "system", content: prompt }, ...history];

  const ctrl = new AbortController();
  req.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
  const timer = setTimeout(() => ctrl.abort(), 180000);
  let up;
  try {
    up = await fetch(C.llm.url, {
      method: "POST", signal: ctrl.signal,
      headers: upstreamHeaders(C.llm.apiKey, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        model: agent.model.name || C.llm.model, messages, stream: true,
        temperature: agent.model.temperature,
        max_tokens: { short: 120, medium: 220, long: 380 }[agent.model.replyLength] + 40,
      }),
    });
  } catch (e) { clearTimeout(timer); throw new HttpError(502, `Chat model unreachable: ${e.message}`); }
  if (!up.ok) { clearTimeout(timer); throw new HttpError(502, `Chat model error ${up.status}: ${(await up.text()).slice(0, 300)}`); }

  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache", "X-Accel-Buffering": "no",
    "X-Knowledge-Used": encodeURIComponent(JSON.stringify([...new Set(used)])),
  });

  // Parse the SSE stream; drop any <think>...</think> reasoning some models emit.
  const dec = new TextDecoder(); let buf = ""; let inThink = false; let pending = "";
  const emit = (t) => {
    pending += t;
    let out = "";
    for (;;) {
      if (inThink) { const e = pending.indexOf("</think>"); if (e < 0) { pending = pending.slice(-8); break; } pending = pending.slice(e + 8); inThink = false; }
      else {
        const s = pending.indexOf("<think>");
        if (s < 0) { const keep = pending.lastIndexOf("<"); const cut = keep >= 0 && pending.length - keep < 7 ? keep : pending.length; out += pending.slice(0, cut); pending = pending.slice(cut); break; }
        out += pending.slice(0, s); pending = pending.slice(s + 7); inThink = true;
      }
    }
    if (out) res.write(out);
  };
  try {
    const ct = up.headers.get("content-type") || "";
    if (!ct.includes("event-stream")) {   // server ignored stream:true
      const j = await up.json(); emit(j.choices?.[0]?.message?.content || "");
    } else {
      for await (const ch of up.body) {
        buf += dec.decode(ch, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          try { const d = JSON.parse(data).choices?.[0]?.delta?.content; if (d) emit(d); } catch {}
        }
      }
    }
    if (!inThink && pending) res.write(pending);
  } catch (e) {
    if (!ctrl.signal.aborted) res.write(`\n[Error: ${e.message}]`);
  } finally { clearTimeout(timer); res.end(); }
}

/* Speech to text: the page sends the recorded audio as the raw request body. */
async function stt(req, res, url) {
  needUse(req);
  if (!C.stt.url) throw new HttpError(503, "No speech-to-text model configured on the server (stt.url)");
  const audio = await readBody(req, 25e6);
  if (audio.length < 1000) return json(res, 200, { text: "" });
  const type = (req.headers["content-type"] || "audio/webm").split(";")[0];
  const ext = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav" }[type] || "webm";
  const fd = new FormData();
  fd.append("file", new Blob([audio], { type }), `speech.${ext}`);
  fd.append("model", C.stt.model);
  const lang = url.searchParams.get("language");
  if (lang && /^[a-z]{2}$/.test(lang)) fd.append("language", lang);
  if (url.searchParams.get("prompt")) fd.append("prompt", url.searchParams.get("prompt").slice(0, 400));
  fd.append("response_format", "json");
  let up;
  try { up = await fetch(C.stt.url, { method: "POST", body: fd, headers: upstreamHeaders(C.stt.apiKey), signal: AbortSignal.timeout(90000) }); }
  catch (e) { throw new HttpError(502, `Speech-to-text unreachable: ${e.message}`); }
  if (!up.ok) throw new HttpError(502, `Speech-to-text error ${up.status}: ${(await up.text()).slice(0, 300)}`);
  const raw = await up.text();
  let text = raw;
  try { text = JSON.parse(raw).text ?? ""; } catch {}
  text = String(text).trim();
  if (HALLUCINATIONS.test(text)) text = "";
  return json(res, 200, { text });
}

/* Text to speech: returns audio (mp3 by default). */
async function tts(req, res) {
  needUse(req);
  if (!C.tts.url) throw new HttpError(503, "No text-to-speech model configured on the server (tts.url)");
  const b = await readJSON(req, 1e6);
  const input = String(b.text || "").slice(0, 2000);
  if (!input.trim()) throw new HttpError(400, "No text");
  let up;
  try {
    up = await fetch(C.tts.url, {
      method: "POST", signal: AbortSignal.timeout(90000),
      headers: upstreamHeaders(C.tts.apiKey, { "Content-Type": "application/json" }),
      body: JSON.stringify({ model: b.model || C.tts.model, input, voice: b.voice || "af_heart", speed: Number(b.speed) || 1, response_format: C.tts.format }),
    });
  } catch (e) { throw new HttpError(502, `Text-to-speech unreachable: ${e.message}`); }
  if (!up.ok) throw new HttpError(502, `Text-to-speech error ${up.status}: ${(await up.text()).slice(0, 300)}`);
  res.writeHead(200, { "Content-Type": up.headers.get("content-type") || "audio/mpeg", "Cache-Control": "no-store" });
  for await (const ch of up.body) res.write(ch);
  res.end();
}

/* ---------------- static files ---------------- */
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".md": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8" };
const PUBLIC = /^\/(index\.html|builder\.html|talk\.html|(js|shared|lib|docs)\/[\w.\-\/]+)$/;
async function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === "/") p = "/index.html";
  if (!PUBLIC.test(p) || p.includes("..")) { res.writeHead(404); return res.end("Not found"); }
  const f = path.join(ROOT, p);
  try {
    const data = await fsp.readFile(f);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  } catch { res.writeHead(404); res.end("Not found"); }
}

/* ---------------- server ---------------- */
async function handler(req, res) {
  cors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else await serveStatic(req, res, url);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(req.method, url.pathname, e.message);
    if (!res.headersSent) json(res, status, { error: e.message });
    else res.end();
  }
}

const server = C.tls.key && C.tls.cert
  ? https.createServer({ key: fs.readFileSync(C.tls.key), cert: fs.readFileSync(C.tls.cert) }, handler)
  : http.createServer(handler);
server.listen(C.port, C.host, () => {
  const proto = C.tls.key ? "https" : "http";
  console.log(`VR Voice Agent ${APP_VERSION} on ${proto}://localhost:${C.port}`);
  console.log(`  builder:  ${proto}://localhost:${C.port}/builder.html`);
  console.log(`  chat model:      ${C.llm.url || "(not set)"} ${C.llm.model}`);
  console.log(`  speech-to-text:  ${C.stt.url || "(not set)"} ${C.stt.model}`);
  console.log(`  text-to-speech:  ${C.tts.url || "(not set)"} ${C.tts.model}`);
  console.log(`  access key: ${C.accessKey ? "on" : "off"}, admin key: ${C.adminKey ? "on" : "off"}`);
});
