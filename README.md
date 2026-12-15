# VR Voice Agent

Talk with an AI character by voice inside a VR app. The conversation runs in a web page, so a Unity app only needs a browser panel to use it.

- **Builder** (`builder.html`): set up each agent: name, role, objective, personality, who they talk to, opening line, language (English, Bahasa Melayu or both), knowledge bank (typed text or uploaded PDF, Word, text, Markdown or CSV files), rules, sessions, time limit, voice, temperature, reply length and memory. It has a text test chat and a preview of the exact instructions the AI receives.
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

## Sessions (a game with several parts)

For a game with several sessions, such as a five-session quit-vaping programme, make **one** agent and add a session card for each part: its title, what happened in that game session, what to reflect on, and an opening line. The builder then shows one headset link per session (`&session=1` … `&session=5`), and the VR app opens the right one, so the user never chooses.

- The agent knows what each session was about and which sessions came before, but **not what the user said last time**: every conversation starts fresh. This suits shared headsets in a clinic, where different people use the same headset.
- The game can tell the agent what happened, either in the link (`&context=resisted%203%20of%204%20cravings`) or from Unity with a `context` message, and the agent can refer to it.
- **Time limit**: with, say, 5 minutes, the agent starts wrapping up at 4 minutes, closes when time is up (with your closing line), and the page tells the VR app `{"type":"ended"}`. It then clears the transcript so the next person can't read it.
- **Safety**: if the user talks about harming themselves (English or Malay), a fixed message is spoken instead of the AI's reply, the page stops listening, and the VR app gets `{"type":"alert"}` so staff can step in. Set the message in the builder; the built-in one points to clinic staff and 999.
- Links made by the builder start by themselves and listen hands-free by default (`&autostart=1&mode=free`).

The example agent **Sara** (`examples/agents/vape-quit-coach.json`) is a five-session quit-vaping coach in Bahasa Melayu. Its session descriptions are placeholders: replace them with what actually happens in your game.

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
| `stt.provider` | `azure` (Azure Speech; best for Malay) or `openai` (any OpenAI-compatible Whisper server) |
| `stt.url`, `stt.model` | For `openai`: the `/audio/transcriptions` URL, e.g. Lemonade if your version serves Whisper, or a faster-whisper server |
| `azure.key`, `azure.region` | Azure Speech resource key and region (e.g. `southeastasia`). Used for Azure voices, and for speech-to-text when `stt.provider` is `azure` |
| `azure.sttLanguages` | Which Azure recognition language to use for each agent language. Default: English `en-US`, Malay `ms-MY`, both `ms-MY` |
| `tts.url`, `tts.model` | For "Speech server" voices: an OpenAI-compatible `/audio/speech` URL, e.g. Kokoro-FastAPI (`http://localhost:8880/v1/audio/speech`). Not needed if every agent uses Azure voices |
| `accessKey` | If set, headsets need it (put it in the headset link, or in the talk page's settings) |
| `adminKey` | If set, the builder needs it to save, delete or test agents. **Set one if the server is reachable from outside your network.** |
| `tls.key`, `tls.cert` | Optional certificate files to serve HTTPS directly |
| `port`, `dataDir` | Defaults 8787 and `data/` |

Each setting can also come from an environment variable: `LLM_URL`, `LLM_MODEL`, `STT_PROVIDER`, `STT_URL`, `TTS_URL`, `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`, `ACCESS_KEY`, `ADMIN_KEY`, `PORT` and so on. Keep the Azure key out of git: `server/config.json` is ignored.

Agents are saved as JSON files in `data/agents/`. Back that folder up. The builder can also export and import an agent as a file.

### Bahasa Melayu: voice and speech recognition

Kokoro and most local voices can't speak Malay, and Whisper's Malay is fair but weaker with Malaysian accents and mixed Malay-English. So for Malay the server uses **Microsoft Azure Speech**:

1. In the Azure portal, create a **Speech** resource (the free tier gives a monthly allowance; check current pricing and limits). Pick a region such as Southeast Asia (Singapore).
2. Copy one of its keys and its region into `azure.key` and `azure.region`, and set `stt.provider` to `azure`.
3. In the builder, choose **Azure voice** and `ms-MY-YasminNeural` (female) or `ms-MY-OsmanNeural` (male). Use **Preview voice** to hear it.

Speech-to-text uses Azure's `ms-MY` recognition for Malay agents. Audio is sent to Azure for each turn (voice and transcription), so check this fits your clinic's data rules; the chat itself stays on your own model server. To keep everything local, use `stt.provider: "openai"` with a Whisper server and a local voice, at lower Malay quality.

The chat model must also write good Malay. Qwen2.5-14B is reasonable; test the example agent in the builder and read the replies with a native speaker before using it with patients.

### Headsets must reach the server over HTTPS

Browsers only allow the microphone on secure pages, and a secure page can't call a plain-HTTP server. So:

- Serve the pages from the agent server itself and give it HTTPS, for example with Tailscale Funnel (`tailscale funnel 8787`), Caddy, or a certificate in `tls`. Then the headset link is just `https://your-server/talk.html?agent=...`.
- Or use the GitHub Pages copy with `&server=https://your-server` in the link. The builder adds this for you when you set a server address.

`http://localhost` counts as secure, so testing on the same computer works without HTTPS.

### Several headsets at once

Every headset's turn uses all three models (Azure handles many requests at once; your local chat model is the usual bottleneck). A local model server usually handles one request at a time, so with several people talking at the same moment, replies queue and pauses grow. Before a class, test with the real number of headsets. If it's too slow, enable parallel requests in your model server, use a smaller or faster model for chat, or run Whisper and Kokoro on a separate machine or GPU. Each headset keeps its own conversation; the server stores nothing about them.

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
