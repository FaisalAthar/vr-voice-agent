/* The context builder: make and edit agents. */
import { APP_VERSION, LANGUAGES, REPLY_LENGTHS, VOICE_PROVIDERS, suggestedVoices, safetyMessage, defaultAgent, normalizeAgent, newId, knowledgeChars, buildSystemPrompt, speakable } from "../shared/agent.js";
import { api, local, getSettings, saveSettings, serverUrl, testModeReply, esc, $, $$, pagesBase } from "./common.js";

const B = { list: [], draft: null, savedJSON: "", isNew: true, server: false, health: null, chat: [], lastQuery: "" };
$("#ver").textContent = APP_VERSION;

/* ---------------- storage: the server, or this browser ---------------- */
const store = {
  list: () => B.server ? api.listAgents() : local.list().then(l => l.map(a => ({ id: a.id, name: a.name, role: a.role, updated: a.updated }))),
  get: (id) => B.server ? api.getAgent(id, true) : local.get(id),
  save: (a) => B.server ? api.saveAgent(a) : local.save(a),
  remove: (id) => B.server ? api.deleteAgent(id) : local.remove(id),
};

let toastT;
function toast(msg, bad = false) {
  const t = $("#toast"); t.textContent = msg; t.className = bad ? "bad" : ""; t.style.display = "block";
  clearTimeout(toastT); toastT = setTimeout(() => t.style.display = "none", bad ? 7000 : 3000);
}
const dirty = () => B.draft && JSON.stringify(B.draft) !== B.savedJSON;
window.addEventListener("beforeunload", e => { if (dirty()) { e.preventDefault(); e.returnValue = ""; } });

/* ---------------- connection ---------------- */
async function connect() {
  const url = serverUrl();
  if (!url) {
    B.server = false;
    $("#connDot").className = "dot warn";
    $("#connTxt").textContent = "No server: agents are saved in this browser only (test mode)";
    return;
  }
  B.server = true;
  try {
    const h = await api.health(); B.health = h;
    const missing = ["llm", "stt", "tts"].filter(k => !h[k].configured).map(k => ({ llm: "chat model", stt: "speech-to-text", tts: "voice" }[k]));
    const keyNote = h.keys.admin && !h.admin ? " · admin key needed to save" : "";
    $("#connDot").className = "dot " + (missing.length || keyNote ? "warn" : "ok");
    $("#connTxt").textContent = `${url}${missing.length ? " · not set up: " + missing.join(", ") : ""}${keyNote}`;
  } catch (e) {
    $("#connDot").className = "dot bad";
    $("#connTxt").textContent = `${url} · can't connect (${e.message})`;
    throw e;
  }
}

/* ---------------- agent list ---------------- */
async function refreshList() {
  B.list = await store.list();
  const el = $("#agentList");
  const items = [...B.list];
  if (B.isNew && B.draft) items.unshift({ id: B.draft.id, name: B.draft.name || "New agent", role: "not saved yet", unsaved: true });
  el.innerHTML = items.length ? items.map(a => `<button class="agentItem ${B.draft && a.id === B.draft.id ? "on" : ""}" data-id="${esc(a.id)}"><b>${esc(a.name || a.id)}</b><small>${esc(a.unsaved ? "not saved yet" : (a.role || ""))}</small></button>`).join("") : `<div class="empty">No agents yet.</div>`;
  $$(".agentItem", el).forEach(b => b.onclick = () => open(b.dataset.id));
}
async function open(id) {
  if (B.draft && id === B.draft.id) return;
  if (dirty() && !confirm("You have unsaved changes. Leave this agent without saving?")) return;
  try {
    const a = await store.get(id);
    if (!a) throw new Error("not found");
    setDraft(normalizeAgent(a), false);
  } catch (e) { toast("Couldn't open the agent: " + e.message, true); }
}
function setDraft(a, isNew) {
  B.draft = a; B.isNew = isNew; B.savedJSON = isNew ? "" : JSON.stringify(a);
  B.chat = []; B.lastQuery = "";
  fill(); refreshList(); resetChat(); updateLink();
  const u = new URL(location.href);
  if (isNew) u.searchParams.delete("edit"); else u.searchParams.set("edit", a.id);
  history.replaceState(null, "", u);
}

/* ---------------- form ---------------- */
function fill() {
  const a = B.draft;
  $$("[data-k]").forEach(el => el.value = a[el.dataset.k] ?? "");
  $("#langOpts").innerHTML = Object.entries(LANGUAGES).map(([k, v]) => `<label class="opt"><input type="radio" name="lang" value="${k}" ${a.language === k ? "checked" : ""}><span>${esc(v.label)}</span></label>`).join("");
  $$("input[name=lang]").forEach(r => r.onchange = () => { a.language = r.value; voiceSuggestions(); safetyNote(); changed(); });
  $$("input[name=kmode]").forEach(r => { r.checked = r.value === a.knowledgeMode; r.onchange = () => { a.knowledgeMode = r.value; changed(); }; });
  $("#vprovOpts").innerHTML = Object.entries(VOICE_PROVIDERS).map(([k, v]) => `<label class="opt"><input type="radio" name="vprov" value="${k}" ${a.voice.provider === k ? "checked" : ""}><span>${esc(v.label)}<small>${esc(v.note)}</small></span></label>`).join("");
  $$("input[name=vprov]").forEach(r => r.onchange = () => {
    a.voice.provider = r.value;
    // pick a sensible voice when switching between Azure and a speech server
    const isAzure = /^[a-z]{2}-[A-Z]{2}-/.test(a.voice.name);
    if (r.value === "azure" && !isAzure) a.voice.name = a.language === "en" ? "en-US-AvaMultilingualNeural" : "ms-MY-YasminNeural";
    if (r.value === "server" && isAzure) a.voice.name = a.language === "en" ? "af_heart" : "idayu";
    $("#f-vname").value = a.voice.name;
    voiceBoxes(); voiceSuggestions(); changed();
  });
  $("#f-limit").value = a.conversation.timeLimitMin;
  $("#f-closing").value = a.conversation.closingLine;
  renderSessions(); safetyNote();
  $("#f-vname").value = a.voice.name;
  $("#f-speed").value = a.voice.speed; $("#o-speed").textContent = Number(a.voice.speed).toFixed(2) + "×";
  $("#f-temp").value = a.model.temperature; $("#o-temp").textContent = Number(a.model.temperature).toFixed(2);
  $("#f-len").innerHTML = Object.entries(REPLY_LENGTHS).map(([k, v]) => `<option value="${k}" ${a.model.replyLength === k ? "selected" : ""}>${esc(v.label)}</option>`).join("");
  $("#f-mem").value = a.model.memoryTurns;
  $("#f-budget").value = a.model.knowledgeBudget;
  $("#f-model").value = a.model.name;
  voiceSuggestions(); voiceBoxes(); browserVoices(); renderKnowledge();
  $("#delBtn").disabled = B.isNew;
}
$$("[data-k]").forEach(el => el.addEventListener("input", () => { B.draft[el.dataset.k] = el.value; changed(); if (el.dataset.k === "name") refreshListName(); }));
function refreshListName() { const b = $(`.agentItem.on b`); if (b) b.textContent = B.draft.name || "New agent"; }
$("#f-vname").addEventListener("input", e => { B.draft.voice.name = e.target.value.trim(); changed(); });
$("#f-speed").addEventListener("input", e => { B.draft.voice.speed = Number(e.target.value); $("#o-speed").textContent = B.draft.voice.speed.toFixed(2) + "×"; changed(); });
$("#f-temp").addEventListener("input", e => { B.draft.model.temperature = Number(e.target.value); $("#o-temp").textContent = B.draft.model.temperature.toFixed(2); changed(); });
$("#f-len").addEventListener("change", e => { B.draft.model.replyLength = e.target.value; changed(); });
$("#f-mem").addEventListener("input", e => { B.draft.model.memoryTurns = Number(e.target.value) || 10; changed(); });
$("#f-budget").addEventListener("input", e => { B.draft.model.knowledgeBudget = Number(e.target.value) || 8000; changed(); renderMeter(); });
$("#f-model").addEventListener("input", e => { B.draft.model.name = e.target.value.trim(); changed(); });
$("#f-bvoice").addEventListener("change", e => { B.draft.voice.browserVoice = e.target.value; changed(); });

function voiceSuggestions() {
  $("#voiceList").innerHTML = suggestedVoices(B.draft.voice.provider, B.draft.language).map(n => `<option value="${n}">`).join("");
}
function safetyNote() {
  $("#safetyDefault").textContent = "Built-in message: \u201C" + safetyMessage({ ...B.draft, safetyMessage: "" }) + "\u201D";
}
$("#f-limit").addEventListener("input", e => { B.draft.conversation.timeLimitMin = Math.max(0, Number(e.target.value) || 0); changed(); });
$("#f-closing").addEventListener("input", e => { B.draft.conversation.closingLine = e.target.value; changed(); });

/* ---------------- sessions ---------------- */
function renderSessions() {
  const ss = B.draft.sessions;
  $("#sessList").innerHTML = ss.map((x, i) => `
    <div class="sess" data-i="${i}">
      <div class="top"><b>Session ${i + 1}</b><input data-f="title" value="${esc(x.title)}" placeholder="Title, e.g. Recognising your triggers">
        <button class="small" data-act="up" title="Move up" ${i ? "" : "disabled"}>↑</button><button class="small danger" data-act="del" title="Remove">✕</button></div>
      <label class="l">What happened in this session <span>what the user did or learned in the game</span></label>
      <textarea data-f="context" placeholder="e.g. The player was at a party where friends offered a vape, and practised saying no.">${esc(x.context)}</textarea>
      <label class="l">What to reflect on</label>
      <textarea data-f="focus" placeholder="e.g. How it felt to say no; one situation this week where they might be offered a vape.">${esc(x.focus)}</textarea>
      <label class="l">Opening line <span>empty = the agent's general opening line</span></label>
      <input data-f="greeting" value="${esc(x.greeting)}" placeholder="e.g. Hai, apa khabar? Macam mana sesi ${i + 1} tadi?">
    </div>`).join("");
  $$(".sess").forEach(el => {
    const i = Number(el.dataset.i);
    $$("[data-f]", el).forEach(f => f.oninput = () => { ss[i][f.dataset.f] = f.value; changed(); if (f.dataset.f === "title") sessionOptions(); });
    el.querySelector("[data-act=del]").onclick = () => { if ((ss[i].context + ss[i].focus).length > 40 && !confirm(`Remove session ${i + 1}?`)) return; ss.splice(i, 1); renderSessions(); changed(); };
    el.querySelector("[data-act=up]").onclick = () => { [ss[i - 1], ss[i]] = [ss[i], ss[i - 1]]; renderSessions(); changed(); };
  });
  sessionOptions();
}
$("#addSessBtn").onclick = () => { B.draft.sessions.push({ title: "", context: "", focus: "", greeting: "" }); renderSessions(); changed(); $$(".sess input[data-f=title]").pop()?.focus(); };
function sessionOptions() {
  const sel = $("#chatSession"), keep = sel.value;
  sel.innerHTML = `<option value="0">No session</option>` + B.draft.sessions.map((x, i) => `<option value="${i + 1}">Session ${i + 1}${x.title ? ": " + esc(x.title) : ""}</option>`).join("");
  sel.value = [...sel.options].some(o => o.value === keep) ? keep : (B.draft.sessions.length ? "1" : "0");
}

function voiceBoxes() {
  $("#serverVoiceBox").classList.toggle("hidden", B.draft.voice.provider === "browser");
  $("#browserVoiceBox").classList.toggle("hidden", B.draft.voice.provider !== "browser");
}
function browserVoices() {
  if (!("speechSynthesis" in window)) { $("#f-bvoice").innerHTML = `<option value="">Not available in this browser</option>`; return; }
  const vs = speechSynthesis.getVoices().filter(v => /^(en|ms)/i.test(v.lang));
  $("#f-bvoice").innerHTML = `<option value="">Automatic (by language)</option>` + vs.map(v => `<option value="${esc(v.name)}" ${v.name === B.draft.voice.browserVoice ? "selected" : ""}>${esc(v.name)} (${esc(v.lang)})</option>`).join("");
}
if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => B.draft && browserVoices();

let promptT;
function changed() {
  $("#saveMsg").textContent = dirty() ? "Unsaved changes" : "";
  clearTimeout(promptT); promptT = setTimeout(renderPrompt, 250);
  updateLink();
}
function testOpts() { return { session: Number($("#chatSession").value) || 0, phase: $("#chatPhase").value, elapsedMin: $("#chatPhase").value === "normal" ? 1 : B.draft.conversation.timeLimitMin || 5, gameContext: $("#chatCtx").value.trim() }; }
function renderPrompt() { if (B.draft) $("#promptOut").textContent = buildSystemPrompt(B.draft, B.lastQuery, null, testOpts()).prompt; }

/* ---------------- knowledge bank ---------------- */
function renderKnowledge() {
  const k = B.draft.knowledge;
  $("#kList").innerHTML = k.map((it, i) => `
    <div class="kitem" data-i="${i}">
      <div class="khead">
        <span>${it.source === "file" ? "📄" : "📝"}</span>
        <input value="${esc(it.title)}" data-f="title" aria-label="Title">
        <span class="badge">${(it.text.length).toLocaleString()} chars</span>
        <button class="small" data-act="toggle">${it._open ? "Hide" : "Edit"}</button>
        <button class="small danger" data-act="del" title="Remove">✕</button>
      </div>
      <div class="kbody ${it._open ? "" : "hidden"}"><textarea data-f="text" spellcheck="false">${esc(it.text)}</textarea>${it.filename ? `<div class="note">From ${esc(it.filename)}</div>` : ""}</div>
    </div>`).join("");
  $$(".kitem").forEach(el => {
    const it = k[Number(el.dataset.i)];
    el.querySelector('[data-f=title]').oninput = e => { it.title = e.target.value; changed(); };
    el.querySelector('[data-f=text]').oninput = e => { it.text = e.target.value; el.querySelector(".badge").textContent = it.text.length.toLocaleString() + " chars"; changed(); renderMeter(); };
    el.querySelector('[data-act=toggle]').onclick = () => { it._open = !it._open; renderKnowledge(); };
    el.querySelector('[data-act=del]').onclick = () => { if (it.text.length > 200 && !confirm(`Remove "${it.title}"?`)) return; k.splice(k.indexOf(it), 1); renderKnowledge(); changed(); };
  });
  renderMeter();
}
function renderMeter() {
  const n = knowledgeChars(B.draft.knowledge), budget = B.draft.model.knowledgeBudget;
  $("#kMeter").innerHTML = !B.draft.knowledge.length ? "No knowledge yet. The agent will rely on its objective and the model's general knowledge."
    : `<b>${B.draft.knowledge.length}</b> item(s), <b>${n.toLocaleString()}</b> characters (about ${Math.round(n / 4).toLocaleString()} tokens). ` +
      (n <= budget ? "All of it is sent with every question." : `<span class="warnTxt">More than ${budget.toLocaleString()} characters, so only the best-matching passages are sent with each question.</span>`);
}
// keep the editor-only _open flag out of saved files
const clean = a => ({ ...a, knowledge: a.knowledge.map(({ _open, ...k }) => k) });

$("#addTextBtn").onclick = () => { B.draft.knowledge.push({ id: newId("k"), title: "Notes " + (B.draft.knowledge.length + 1), source: "text", text: "", _open: true }); renderKnowledge(); changed(); $$(".kitem textarea").pop()?.focus(); };
$("#uploadBtn").onclick = () => $("#fileIn").click();
$("#fileIn").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };
const drop = $("#drop");
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => addFiles([...e.dataTransfer.files]));

async function addFiles(files) {
  for (const f of files) {
    toast(`Reading ${f.name}…`);
    try {
      const text = (await extractText(f)).replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      if (!text) { toast(`No text found in ${f.name}. If it's a scanned PDF, it needs OCR first.`, true); continue; }
      B.draft.knowledge.push({ id: newId("k"), title: f.name.replace(/\.[^.]+$/, ""), source: "file", filename: f.name, text });
      renderKnowledge(); changed();
      toast(`Added ${f.name}: ${text.length.toLocaleString()} characters`);
    } catch (e) { console.error(e); toast(`Couldn't read ${f.name}: ${e.message}`, true); }
  }
}
async function extractText(f) {
  const ext = f.name.split(".").pop().toLowerCase();
  if (ext === "pdf") {
    const pdfjs = await import("../lib/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("../lib/pdf.worker.min.mjs", import.meta.url).href;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      let s = ""; for (const it of c.items) { s += it.str; s += it.hasEOL ? "\n" : (it.str.endsWith(" ") ? "" : " "); }
      pages.push(s.replace(/ +\n/g, "\n").trim());
    }
    return pages.join("\n\n");
  }
  if (ext === "docx") {
    if (!window.mammoth) await new Promise((res, rej) => { const s = document.createElement("script"); s.src = new URL("../lib/mammoth.browser.min.js", import.meta.url).href; s.onload = res; s.onerror = () => rej(new Error("couldn't load the Word reader")); document.head.append(s); });
    return (await window.mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() })).value;
  }
  if (ext === "doc") throw new Error("old .doc files aren't supported; save it as .docx or PDF");
  if (ext === "html" || ext === "htm") return new DOMParser().parseFromString(await f.text(), "text/html").body.innerText || "";
  if (["txt", "md", "markdown", "csv", "json", "tsv"].includes(ext) || f.type.startsWith("text/")) return f.text();
  throw new Error("unsupported file type (use PDF, Word .docx, or text)");
}

/* ---------------- save, delete, duplicate, import, export ---------------- */
$("#saveBtn").onclick = async () => {
  const a = B.draft;
  if (!a.name.trim()) { toast("Give the agent a name first.", true); $("#f-name").focus(); return; }
  if (B.isNew) a.id = uniqueId(newId(a.name));
  a.updated = new Date().toISOString();
  $("#saveBtn").disabled = true;
  try {
    await store.save(clean(a));
    B.isNew = false; B.savedJSON = JSON.stringify(a);
    $("#delBtn").disabled = false;
    const u = new URL(location.href); u.searchParams.set("edit", a.id); history.replaceState(null, "", u);
    await refreshList(); changed(); updateLink();
    toast("Saved");
  } catch (e) { toast("Couldn't save: " + (e.status === 401 ? "the server needs the admin key (Server settings)" : e.message), true); }
  finally { $("#saveBtn").disabled = false; }
};
function uniqueId(id) { return B.list.some(x => x.id === id) ? uniqueId(newId(B.draft.name)) : id; }
$("#delBtn").onclick = async () => {
  if (B.isNew || !confirm(`Delete "${B.draft.name}"? Headsets using its link will stop working.`)) return;
  try { await store.remove(B.draft.id); B.savedJSON = JSON.stringify(B.draft); toast("Deleted"); B.draft = null; await refreshList(); B.list.length ? open(B.list[0].id) : setDraft(defaultAgent(), true); }
  catch (e) { toast("Couldn't delete: " + e.message, true); }
};
$("#newBtn").onclick = () => { if (dirty() && !confirm("You have unsaved changes. Start a new agent anyway?")) return; setDraft(defaultAgent(), true); $("#f-name").focus(); };
$("#dupBtn").onclick = () => {
  if (dirty() && !confirm("Duplicate includes your unsaved changes. Continue?")) return;
  const c = normalizeAgent(JSON.parse(JSON.stringify(clean(B.draft))));
  c.name = (c.name || "Agent") + " (copy)"; c.id = newId(c.name);
  setDraft(c, true); toast("Copy made. Save it to keep it.");
};
$("#exportBtn").onclick = () => {
  const blob = new Blob([JSON.stringify(clean(B.draft), null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = (B.draft.name || "agent").replace(/[^\w\- ]+/g, "") + ".agent.json"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
$("#importBtn").onclick = () => $("#importFile").click();
$("#importFile").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  if (dirty() && !confirm("You have unsaved changes. Import anyway?")) return;
  try {
    const a = normalizeAgent(JSON.parse(await f.text()));
    a.id = newId(a.name || "imported");
    setDraft(a, true); toast("Imported. Check it, then Save.");
  } catch (err) { toast("That file isn't an agent file: " + err.message, true); }
};

/* ---------------- headset links ---------------- */
function linkFor(session) {
  const u = new URL(pagesBase() + "talk.html");
  u.searchParams.set("agent", B.draft.id);
  if (session) u.searchParams.set("session", session);
  const s = getSettings(), srv = serverUrl();
  if (srv && srv !== location.origin) u.searchParams.set("server", srv);
  if ($("#linkKey").checked && s.accessKey) u.searchParams.set("key", s.accessKey);
  if ($("#linkAuto").checked) u.searchParams.set("autostart", "1");
  if ($("#linkFree").checked) u.searchParams.set("mode", "free");
  return u.toString();
}
function updateLink() {
  const box = $("#linkList");
  if (!B.draft || B.isNew) { box.innerHTML = `<p class="note">Save the agent to get its links.</p>`; return; }
  const saved = JSON.parse(B.savedJSON || "{}");
  const n = (saved.sessions || []).length;
  const rows = n ? saved.sessions.map((x, i) => ({ label: `Session ${i + 1}${x.title ? ": " + x.title : ""}`, url: linkFor(i + 1) })) : [{ label: "", url: linkFor(0) }];
  box.innerHTML = rows.map((r, i) => `<div class="linkRow">${r.label ? `<div class="lbl">${esc(r.label)}</div>` : ""}<div class="linkBox"><input readonly value="${esc(r.url)}"><button class="small" data-copy="${i}">Copy</button><button class="small" data-open="${i}">Open</button></div></div>`).join("") +
    (dirty() && JSON.stringify(B.draft.sessions) !== JSON.stringify(saved.sessions || []) ? `<p class="note warnTxt">Sessions changed: save to update these links.</p>` : "");
  $$("[data-copy]", box).forEach(b => b.onclick = async () => { const v = rows[b.dataset.copy].url; try { await navigator.clipboard.writeText(v); } catch { const t = b.previousElementSibling; t.select(); document.execCommand("copy"); } toast("Link copied"); });
  $$("[data-open]", box).forEach(b => b.onclick = () => { if (dirty()) toast("Note: the link uses the saved version. Save to include your changes."); window.open(rows[b.dataset.open].url, "_blank"); });
}
$("#linkKey").onchange = updateLink; $("#linkAuto").onchange = updateLink; $("#linkFree").onchange = updateLink;

/* ---------------- voice preview ---------------- */
$("#previewBtn").onclick = async () => {
  const a = B.draft;
  const sess = a.sessions[(Number($("#chatSession").value) || 0) - 1];
  const text = speakable((sess && sess.greeting) || a.greeting) || (a.language !== "en" ? `Hai, saya ${a.name || "pembantu anda"}.` : `Hi, I'm ${a.name || "your assistant"}.`);
  $("#previewNote").textContent = "";
  try {
    if (a.voice.provider !== "browser") {
      if (!B.server) throw new Error("connect a server to hear Azure or speech-server voices, or choose the browser voice");
      $("#previewNote").textContent = "Generating…";
      const buf = await api.tts(text.slice(0, 300), a.voice.name, a.voice.speed, undefined, a.voice.provider);
      const au = new Audio(URL.createObjectURL(new Blob([buf])));
      await au.play(); $("#previewNote").textContent = "";
    } else {
      if (!("speechSynthesis" in window)) throw new Error("this browser has no built-in voices");
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const v = speechSynthesis.getVoices();
      u.voice = v.find(x => x.name === a.voice.browserVoice) || v.find(x => x.lang.startsWith(a.language !== "en" ? "ms" : "en")) || null;
      u.rate = a.voice.speed; speechSynthesis.speak(u);
      $("#previewNote").textContent = "Browser voices differ on each device, including the headset.";
    }
  } catch (e) { $("#previewNote").textContent = ""; toast("Voice preview failed: " + e.message, true); }
};

/* ---------------- text test chat ---------------- */
function resetChat() {
  B.chat = []; $("#chatLog").innerHTML = "";
  const sess = B.draft.sessions[(Number($("#chatSession").value) || 0) - 1];
  const g = ((sess && sess.greeting.trim()) || B.draft.greeting).trim();
  if (g) { B.chat.push({ role: "assistant", content: g }); chatMsg("agent", g); }
  else chatMsg("sys", "Ask a question to test the agent.");
  renderPrompt();
}
function chatMsg(cls, text) { const d = document.createElement("div"); d.className = "cm " + cls; d.textContent = text; $("#chatLog").append(d); $("#chatLog").scrollTop = 1e9; return d; }
$("#chatReset").onclick = resetChat;
$("#chatSession").onchange = resetChat;
$("#chatPhase").onchange = renderPrompt;
$("#chatCtx").addEventListener("input", () => { clearTimeout(promptT); promptT = setTimeout(renderPrompt, 250); });
$("#chatIn").addEventListener("keydown", e => { if (e.key === "Enter") $("#chatSend").click(); });
$("#chatSend").onclick = async () => {
  const q = $("#chatIn").value.trim(); if (!q) return;
  $("#chatIn").value = ""; chatMsg("user", q);
  B.chat.push({ role: "user", content: q }); B.lastQuery = B.chat.filter(m => m.role === "user").slice(-2).map(m => m.content).join(" "); renderPrompt();
  const d = chatMsg("agent", "…");
  $("#chatSend").disabled = true;
  try {
    let text, used = [];
    if (B.server) ({ text, used } = await api.chat({ agent: clean(B.draft), messages: B.chat, ...testOpts() }, t => { d.textContent = speakable(t) || "…"; $("#chatLog").scrollTop = 1e9; }));
    else text = testModeReply(B.draft, q);
    text = speakable(text);
    d.textContent = text || "(no reply)";
    if (used.length) { const u = document.createElement("span"); u.className = "used"; u.textContent = "Knowledge used: " + used.join(", "); d.append(u); }
    B.chat.push({ role: "assistant", content: text });
  } catch (e) {
    d.className = "cm sys"; d.textContent = "Error: " + (e.status === 401 ? "testing an unsaved agent needs the admin key (Server settings)" : e.message);
    B.chat.pop();
  } finally { $("#chatSend").disabled = false; }
};

/* ---------------- settings ---------------- */
$("#setBtn").onclick = () => { const s = getSettings(); $("#s-server").value = s.server; $("#s-admin").value = s.adminKey; $("#s-access").value = s.accessKey; $("#setModal").classList.remove("hidden"); };
$("#s-cancel").onclick = () => $("#setModal").classList.add("hidden");
$("#s-save").onclick = () => {
  if (dirty() && !confirm("Reloading will lose unsaved changes. Continue?")) return;
  B.savedJSON = JSON.stringify(B.draft);
  saveSettings({ server: $("#s-server").value.trim().replace(/\/+$/, ""), adminKey: $("#s-admin").value.trim(), accessKey: $("#s-access").value.trim() });
  location.href = location.pathname;
};

/* ---------------- start ---------------- */
(async function boot() {
  try { await connect(); }
  catch { B.server = true; }
  try {
    await refreshList();
    const want = new URLSearchParams(location.search).get("edit");
    const first = B.list.find(a => a.id === want) || B.list[0];
    if (first) { const a = await store.get(first.id); setDraft(normalizeAgent(a), false); }
    else setDraft(defaultAgent(), true);
  } catch (e) {
    setDraft(defaultAgent(), true);
    toast("Couldn't load agents from the server: " + e.message, true);
  }
})();
