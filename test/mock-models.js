/* Stand-in model servers for testing: an OpenAI-compatible chat model (streaming),
   speech-to-text and text-to-speech. Not used in real deployments. */
import http from "node:http";

export function wav(seconds = 0.4, hz = 440) {
  const rate = 16000, n = Math.floor(rate * seconds), b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * i / rate) * 3000), 44 + i * 2);
  return b;
}

export function startMock(port) {
  const log = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    if (req.url.endsWith("/chat/completions")) {
      const j = JSON.parse(body.toString());
      log.push({ kind: "chat", body: j });
      const last = j.messages.filter(m => m.role === "user").pop()?.content || "";
      const reply = `<think>internal reasoning</think>You asked: ${last} If you feel dizzy, take the headset off and sit down. Then tell a staff member.`;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const piece of reply.match(/.{1,7}/gs)) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        await new Promise(r => setTimeout(r, 5));
      }
      res.end("data: [DONE]\n\n");
    } else if (req.url.endsWith("/audio/transcriptions")) {
      log.push({ kind: "stt", bytes: body.length, wav: body.includes('filename="speech.wav"') && body.includes("RIFF") });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "What if I feel dizzy?" }));
    } else if (req.url.endsWith("/audio/speech")) {
      const j = JSON.parse(body.toString());
      log.push({ kind: "tts", body: j });
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(wav());
    } else if (req.url.startsWith("/azure/tts")) {
      log.push({ kind: "azure-tts", ssml: body.toString(), key: req.headers["ocp-apim-subscription-key"], format: req.headers["x-microsoft-outputformat"] });
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end(wav());
    } else if (req.url.startsWith("/azure/stt")) {
      const u = new URL(req.url, "http://x");
      log.push({ kind: "azure-stt", language: u.searchParams.get("language"), type: req.headers["content-type"], bytes: body.length, riff: body.subarray(0, 4).toString() });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ RecognitionStatus: "Success", DisplayText: "Saya rasa okay." }));
    } else { res.writeHead(404); res.end(); }
  });
  return new Promise(r => srv.listen(port, () => r({ srv, log })));
}
