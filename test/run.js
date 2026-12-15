/* End-to-end test: stand-in models + the agent server + both pages in Chromium with a fake microphone.
   Run: npm test   (needs Playwright with Chromium installed) */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMock, wav } from "./mock-models.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SHOTS = process.env.SHOTS || path.join(os.tmpdir(), "vva-shots");
fs.mkdirSync(SHOTS, { recursive: true });

let failures = 0;
const ok = (cond, msg) => { console.log((cond ? "  ✓ " : "  ✗ ") + msg); if (!cond) failures++; };

const { srv: mock, log } = await startMock(9911);
const data = fs.mkdtempSync(path.join(os.tmpdir(), "vva-data-"));
const server = spawn(process.execPath, [path.join(ROOT, "server/server.js")], {
  env: { ...process.env, PORT: "9910", HOST: "127.0.0.1", DATA_DIR: data, ADMIN_KEY: "admin", ACCESS_KEY: "access", CONFIG: "/nonexistent",
    LLM_URL: "http://127.0.0.1:9911/v1/chat/completions", LLM_MODEL: "mock",
    STT_URL: "http://127.0.0.1:9911/v1/audio/transcriptions", TTS_URL: "http://127.0.0.1:9911/v1/audio/speech" },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise(r => server.stdout.on("data", d => String(d).includes("VR Voice Agent") && r()));
const B = "http://127.0.0.1:9910";

try {
  console.log("API");
  const h = await (await fetch(B + "/api/health")).json();
  ok(h.ok && h.llm.configured && h.stt.configured && h.tts.configured, "health reports all three models");
  ok((await fetch(B + "/api/agents")).status === 401, "agent list needs the access key");
  const list = await (await fetch(B + "/api/agents", { headers: { "X-Access-Key": "access" } })).json();
  ok(list.some(a => a.id === "vr-lab-guide"), "example agent is installed on first run");
  const pub = await (await fetch(B + "/api/agents/vr-lab-guide", { headers: { "X-Access-Key": "access" } })).json();
  ok(!("knowledge" in pub) && pub.knowledgeCount === 3, "headset view of an agent leaves out the knowledge text");
  ok((await fetch(B + "/api/agents/vr-lab-guide?full=1", { headers: { "X-Access-Key": "access" } })).status === 401, "full agent needs the admin key");
  ok((await fetch(B + "/api/agents/x", { method: "PUT", headers: { "X-Access-Key": "access" }, body: "{}" })).status === 401, "saving needs the admin key");
  ok((await fetch(B + "/server/server.js")).status === 404 && (await fetch(B + "/data/agents/vr-lab-guide.json")).status === 404, "server code and data are not served");
  const chat = await fetch(B + "/api/chat", { method: "POST", headers: { "X-Access-Key": "access", "Content-Type": "application/json" }, body: JSON.stringify({ agentId: "vr-lab-guide", messages: [{ role: "user", content: "I feel dizzy" }] }) });
  const reply = await chat.text();
  ok(reply.startsWith("You asked: I feel dizzy") && !reply.includes("think"), "chat streams the reply with the reasoning removed");
  const sys = log.filter(l => l.kind === "chat").pop().body.messages[0].content;
  ok(sys.includes("You are Aina") && sys.includes("stop as soon as you feel unwell") && sys.includes("Bahasa Melayu"), "system prompt has the role, knowledge and language");

  console.log("Builder");
  // fake microphone: 1.5 s of "speech" (a tone), then 4 s of silence, looping
  const mic = path.join(os.tmpdir(), "vva-mic.wav");
  const tone = wav(1.5, 300), quiet = Buffer.alloc(16000 * 2 * 4);
  const pcm = Buffer.concat([tone.subarray(44), quiet]);
  const hdr = Buffer.from(tone.subarray(0, 44)); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(mic, Buffer.concat([hdr, pcm]));
  const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`, "--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await ctx.addInitScript(() => localStorage.setItem("vva.settings", JSON.stringify({ server: "", adminKey: "admin", accessKey: "access" })));
  const errors = [];
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push("builder: " + e.message));
  page.on("console", m => m.type() === "error" && errors.push("builder console: " + m.text()));
  await page.goto(B + "/builder.html");
  await page.waitForFunction(() => document.querySelector("#f-name").value === "Aina");
  ok(true, "opens the example agent");
  ok((await page.textContent("#connTxt")).includes(B), "shows the server connection");
  await page.click("#newBtn");
  await page.fill("#f-name", "Test Nurse");
  await page.fill("#f-role", "a ward nurse");
  await page.fill("#f-objective", "Answer questions about the lab");
  await page.click("input[name=lang][value=ms]");
  await page.setInputFiles("#fileIn", ["fixtures/opening-hours.pdf", "fixtures/fire-safety.docx", "fixtures/notes.txt"].map(f => path.join(HERE, f)));
  await page.waitForFunction(() => document.querySelectorAll(".kitem").length === 3, null, { timeout: 15000 });
  const texts = await page.evaluate(() => [...document.querySelectorAll(".kitem textarea")].map(t => t.value));
  ok(texts.some(t => t.includes("opens at 9am")), "reads a PDF");
  ok(texts.some(t => t.includes("assembly point")), "reads a Word file");
  ok(texts.some(t => t.includes("4321")), "reads a text file");
  await page.click("#addTextBtn");
  await page.locator(".kitem textarea").last().fill("The lab coffee machine is on level 2.");
  await page.fill("#chatIn", "When does the lab open?");
  await page.click("#chatSend");
  await page.waitForFunction(() => [...document.querySelectorAll(".cm.agent")].some(d => d.textContent.includes("You asked")));
  ok(true, "test chat answers with the unsaved agent");
  ok((await page.textContent("#promptOut")).includes("opens at 9am"), "instructions preview includes the knowledge");
  ok((await page.textContent("#promptOut")).includes("Always reply in Bahasa Melayu"), "instructions preview follows the language choice");
  await page.click("#saveBtn");
  await page.waitForFunction(() => document.querySelector("#linkOut").value.includes("talk.html?agent=test-nurse-"));
  const link = await page.inputValue("#linkOut");
  ok(true, "save gives a headset link: " + link);
  const saved = await (await fetch(B + "/api/agents/" + new URL(link).searchParams.get("agent") + "?full=1", { headers: { "X-Admin-Key": "admin" } })).json();
  ok(saved.knowledge.length === 4 && saved.language === "ms" && !saved.knowledge.some(k => "_open" in k), "saved agent is on the server, cleanly");
  await page.screenshot({ path: path.join(SHOTS, "builder.png"), fullPage: true });

  console.log("Talk page");
  const talk = await ctx.newPage();
  talk.on("pageerror", e => errors.push("talk: " + e.message));
  talk.on("console", m => m.type() === "error" && errors.push("talk console: " + m.text()));
  await talk.setViewportSize({ width: 1280, height: 800 });
  await talk.goto(B + "/talk.html");
  await talk.waitForSelector(".agentBtn");
  ok((await talk.locator(".agentBtn").count()) === 2, "without ?agent= it lists the agents to choose from");
  await talk.goto(B + "/talk.html?agent=vr-lab-guide");
  await talk.click("#goBtn");
  const ttsBefore = log.filter(l => l.kind === "tts").length;
  await talk.waitForFunction(() => document.querySelector("#status").textContent === "Ready" && document.querySelectorAll(".msg.agent").length === 1, null, { timeout: 15000 });
  ok(log.filter(l => l.kind === "tts").length >= 1 && log.find(l => l.kind === "tts").body.voice === "af_heart", "greeting is spoken with the agent's server voice");
  await talk.click("#modes button[data-mode=hold]");
  await talk.keyboard.down("Space");
  await talk.waitForFunction(() => document.querySelector("#status").textContent === "Listening");
  await talk.waitForTimeout(1500);
  await talk.keyboard.up("Space");
  await talk.waitForFunction(() => [...document.querySelectorAll(".msg.agent")].some(d => d.textContent.includes("tell a staff member")), null, { timeout: 20000 });
  await talk.waitForFunction(() => document.querySelector("#status").textContent === "Ready", null, { timeout: 20000 });
  const stt = log.filter(l => l.kind === "stt").pop();
  ok(stt && stt.bytes > 1000, `microphone audio reaches speech-to-text (${stt && stt.bytes} bytes)`);
  ok(await talk.locator(".msg.user", { hasText: "What if I feel dizzy?" }).count() === 1, "what the user said is shown");
  const ttsTexts = log.filter(l => l.kind === "tts").slice(ttsBefore).map(l => l.body.input);
  ok(ttsTexts.length >= 4, `reply is spoken sentence by sentence (${ttsTexts.length} voice requests)`);
  ok(!ttsTexts.join(" ").includes("think"), "the voice never reads the model's reasoning");
  const lastChat = log.filter(l => l.kind === "chat").pop().body;
  ok(lastChat.messages[1].role === "assistant" && lastChat.messages[1].content.startsWith("Hi, I'm Aina"), "the greeting is part of the conversation history");
  await talk.screenshot({ path: path.join(SHOTS, "talk.png") });

  // interrupt: start a turn by typing, stop while it speaks
  await talk.click("#kbBtn");
  await talk.fill("#typeIn", "Tell me more");
  await talk.press("#typeIn", "Enter");
  await talk.waitForFunction(() => ["Speaking", "Thinking…"].includes(document.querySelector("#status").textContent));
  await talk.click("#stopBtn");
  await talk.waitForFunction(() => document.querySelector("#status").textContent === "Ready");
  ok(true, "Stop interrupts the reply and returns to Ready");

  // tap to talk: recording stops by itself when the speaker pauses
  const sttBefore = log.filter(l => l.kind === "stt").length;
  await talk.click("#modes button[data-mode=tap]");
  await talk.click("#talkBtn");
  await talk.waitForFunction(() => document.querySelector("#status").textContent === "Listening");
  const t0 = Date.now();
  await talk.waitForFunction(n => window.__sttDone || document.querySelector("#status").textContent !== "Listening", null, { timeout: 15000 });
  const took = Date.now() - t0;
  await talk.waitForFunction(() => document.querySelector("#status").textContent === "Ready", null, { timeout: 20000 });
  ok(log.filter(l => l.kind === "stt").length === sttBefore + 1 && took < 9000, `tap to talk stops listening by itself after a pause (${(took / 1000).toFixed(1)} s)`);

  console.log("Test mode (no server)");
  const tm = await ctx.newPage();
  tm.on("pageerror", e => errors.push("test mode: " + e.message));
  await tm.goto(B + "/builder.html?server=local");
  await tm.waitForFunction(() => document.querySelector("#connTxt").textContent.includes("this browser only"));
  await tm.fill("#f-name", "Local Agent");
  await tm.click("#addTextBtn");
  await tm.locator(".kitem textarea").last().fill("The lab opens at 9am on weekdays.");
  await tm.click("#saveBtn");
  await tm.waitForFunction(() => document.querySelector("#linkOut").value.includes("talk.html"));
  const localLink = await tm.inputValue("#linkOut");
  await tm.goto(localLink + "&server=local");
  await tm.click("#goBtn");
  await tm.click("#kbBtn");
  await tm.fill("#typeIn", "when does the lab open");
  await tm.press("#typeIn", "Enter");
  await tm.waitForFunction(() => [...document.querySelectorAll(".msg.agent")].some(d => d.textContent.includes("9am")), null, { timeout: 15000 });
  ok(true, "test mode answers from the knowledge bank without a server");

  ok(errors.length === 0, "no page errors" + (errors.length ? ":\n    " + errors.join("\n    ") : ""));
  await browser.close();
} catch (e) {
  console.error(e); failures++;
} finally {
  server.kill(); mock.close();
  fs.rmSync(data, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
console.log("Screenshots:", SHOTS);
process.exit(failures ? 1 : 0);
