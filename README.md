# VR Voice Agent

Talk with an AI character by voice inside a VR app. The conversation runs in a web page, so a Unity app only needs a browser panel to use it.

- **Builder** (`builder.html`): set up each agent: name, role, objective, personality, who they talk to, opening line, language (English, Bahasa Melayu or both), knowledge bank (typed text or uploaded PDF, Word, text, Markdown or CSV files), rules, voice, temperature, reply length and memory. It has a text test chat and a preview of the exact instructions the AI receives.
- **Talk** (`talk.html`): the page for the headset. Tap the microphone and talk; the agent answers out loud. Big buttons for a VR pointer; tap to talk, hold to talk, or hands-free. You can interrupt it.
- **Agent server** (`server/server.js`): stores the agents for every headset and connects to your own models: a chat model, speech-to-text (Whisper) and a voice (Kokoro or similar). No npm packages needed.

Live pages (test mode until you connect a server): https://faisalathar.github.io/vr-voice-agent/

```
Headset (Unity app)                    Agent server (one, for all headsets)       Your models
┌──────────────────────┐  https   ┌──────────────────────────────────┐   ┌───────────────────────┐
│ browser panel:        │ ───────▶ │ /api/stt  ─────────────────────── │──▶│ Whisper (speech→text) │
│ talk.html?agent=...   │          │ /api/chat + knowledge + prompt ── │──▶│ chat model (Lemonade) │
│                       │ ◀─────── │ /api/tts  ─────────────────────── │──▶│ Kokoro (text→speech)  │
└──────────────────────┘          │ agents saved in data/agents/      │   └───────────────────────┘
                                   └──────────────────────────────────┘
```

## How a turn works

1. The page records the user (it stops by itself when they pause, or when they release the button in hold mode).
2. The server sends the audio to speech-to-text.
3. The server builds the instructions from the agent's settings, adds the knowledge passages that match what was said, and streams the chat model's reply.
4. As each sentence of the reply arrives, the page asks for its audio and plays it, so the agent starts speaking before the whole reply is written.

## Test mode (no server)

Open the pages on GitHub Pages or any web server without a server address set. Agents are saved in that browser only, and replies are the best-matching knowledge passage rather than AI. Speech input uses the browser's own recognition where it exists (desktop Chrome, Edge, Safari; not the Quest browser). Use it to try the builder and the page layout.

## Running the agent server

Needs Node 18 or newer on a computer that can reach your models.

```bash
git clone https://github.com/FaisalAthar/vr-voice-agent.git
```

```bash
cd vr-voice-agent && cp server/config.example.json server/config.json
```

Edit `server/config.json`, then:

```bash
npm start
```

Open `http://localhost:8787/builder.html`. The example agent "Aina" (a VR lab guide) is installed on first run.

### config.json

| Setting | What it is |
|---|---|
| `llm.url`, `llm.model` | An OpenAI-compatible chat completions URL and model, e.g. Lemonade `http://localhost:8000/api/v1/chat/completions` |
| `stt.url`, `stt.model` | An OpenAI-compatible `/audio/transcriptions` URL: Lemonade if your version serves Whisper, or e.g. a faster-whisper server |
| `tts.url`, `tts.model` | An OpenAI-compatible `/audio/speech` URL: e.g. Kokoro-FastAPI (`http://localhost:8880/v1/audio/speech`) |
| `accessKey` | If set, headsets need it (put it in the headset link, or in the talk page's settings) |
| `adminKey` | If set, the builder needs it to save, delete or test agents. **Set one if the server is reachable from outside your network.** |
| `tls.key`, `tls.cert` | Optional certificate files to serve HTTPS directly |
| `port`, `dataDir` | Defaults 8787 and `data/` |

Each setting can also come from an environment variable: `LLM_URL`, `LLM_MODEL`, `STT_URL`, `TTS_URL`, `ACCESS_KEY`, `ADMIN_KEY`, `PORT` and so on.

Agents are saved as JSON files in `data/agents/`. Back that folder up. The builder can also export and import an agent as a file.

### Malay voices

Kokoro has no Malay voice. For Bahasa Melayu agents, point `tts.url` at a speech server that has Malay voices, for example an OpenAI-compatible edge-tts server with `ms-MY-YasminNeural` or `ms-MY-OsmanNeural` (these use Microsoft's online service), or set the agent to **Browser voice** if the headset has a Malay voice. Whisper understands Malay, so speech input works either way. Only one voice server can be set per server for now; if you need Kokoro for English and another server for Malay, that's a small change.

### Headsets must reach the server over HTTPS

Browsers only allow the microphone on secure pages, and a secure page can't call a plain-HTTP server. So:

- Serve the pages from the agent server itself and give it HTTPS, for example with Tailscale Funnel (`tailscale funnel 8787`), Caddy, or a certificate in `tls`. Then the headset link is just `https://your-server/talk.html?agent=...`.
- Or use the GitHub Pages copy with `&server=https://your-server` in the link. The builder adds this for you when you set a server address.

`http://localhost` counts as secure, so testing on the same computer works without HTTPS.

### Several headsets at once

Every headset's turn uses all three models. A local model server usually handles one request at a time, so with several people talking at the same moment, replies queue and pauses grow. Before a class, test with the real number of headsets. If it's too slow, enable parallel requests in your model server, use a smaller or faster model for chat, or run Whisper and Kokoro on a separate machine or GPU. Each headset keeps its own conversation; the server stores nothing about them.

## Unity (Meta Quest)

See [docs/unity.md](docs/unity.md) and the ready-made [VoiceAgentPanel.cs](docs/unity/VoiceAgentPanel.cs).

## Knowledge bank

- Uploaded files are turned into text in the browser; the original files are not kept. Check the text after uploading. Scanned PDFs have no text and need OCR first. Old `.doc` files: save as `.docx` or PDF.
- If all the knowledge fits in "Knowledge per reply" (default 8,000 characters, about 2,000 tokens), all of it is sent with every question. If not, it is split into passages and only the ones that best match what the user just said are sent (keyword search, works for English and Malay). Raise the limit if your model has a large context window.
- "Only from the knowledge" makes the agent refuse anything not in it, with your "When they don't know" line.

## Testing

```bash
npm test
```

Starts stand-in models, the server and both pages in Chromium with a fake microphone, and checks the whole flow: file reading (PDF, Word, text), saving, keys, speech to text, streaming replies, sentence-by-sentence speech, interrupting, push-to-talk, automatic stop on a pause, and test mode. Needs Playwright with Chromium.

## Files

| Path | What |
|---|---|
| `builder.html`, `js/builder.js` | Agent builder |
| `talk.html`, `js/talk.js` | Headset page |
| `js/common.js` | Settings, server calls, this-browser storage |
| `shared/agent.js` | Agent format, knowledge search, the instructions sent to the AI (used by pages and server) |
| `server/server.js` | Agent server |
| `examples/agents/` | Example agent, copied in on first run |
| `lib/` | pdf.js and mammoth (Apache-2.0 and BSD-2 licences) for reading PDF and Word files |
| `docs/unity.md`, `docs/unity/` | Unity guide and script |
| `test/` | End-to-end test |
