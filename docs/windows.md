# Setting up on the Windows model machine

These steps install the agent server and the local speech server on the Windows computer that already runs your chat model (Lemonade or LM Studio). Use PowerShell.

## 1. Install the tools (once)

```bash
winget install OpenJS.NodeJS.LTS Git.Git Python.Python.3.12
```

Close and reopen PowerShell afterwards. Python 3.12 is used because some speech packages lag behind newer Python versions.

## 2. Get the code

```bash
cd C:\
```

```bash
git clone https://github.com/FaisalAthar/vr-voice-agent.git
```

```bash
cd C:\vr-voice-agent
```

## 3. Install the speech server

```bash
py -3.12 -m venv .venv
```

```bash
.venv\Scripts\python.exe -m pip install -r speech\requirements.txt
```

Start it once in the foreground to download the models (about 3 GB) and check they load:

```bash
.venv\Scripts\python.exe speech\server.py --port 8890
```

Open http://localhost:8890/health in a browser. When `loading` is empty and `errors` is `{}`, it's ready. Stop it with Ctrl+C.

**AMD graphics:** PyTorch normally uses AMD graphics cards through ROCm on Linux, so on Windows the speech server will most likely run on the CPU. Speech-to-text is fine on a CPU. Check the voice speed in the speech server's window: a line like `spoke 54 chars as idayu in 1.8 s (3.9 s of audio)` keeps up; if the first number is bigger than the second, there will be pauses between sentences. If so:

- try the faster Malay voice: start with `--mms-model facebook/mms-tts-zlm` and choose the voice `mms-zlm` in the builder (non-commercial licence), or
- check whether AMD's PyTorch for Windows supports your graphics card, or
- run the speech server on another computer with an NVIDIA graphics card.

## 4. Configure the agent server

```bash
copy server\config.example.json server\config.json
```

```bash
notepad server\config.json
```

Set:

- `adminKey`: a password for the builder (needed once the server is reachable from the internet).
- `accessKey`: optional password for headsets (put it in the headset links with the builder's "Put the access key in the link").
- `llm.url` and `llm.model`: the same chat model address and name your other simulations use, for example `https://lsctdscoma003.tailfeee99.ts.net/v1/chat/completions` and `qwen2.5-14b-instruct`.
- Leave `stt` and `tts` pointing at `http://localhost:8890/...` (the speech server).

## 5. Start both servers

Double-click `scripts\start-windows.bat`, or run it from PowerShell. Two windows open; keep them open. Then open http://localhost:8787/builder.html and choose **Server settings** to enter the admin key.

To start them automatically after a restart, add `scripts\start-windows.bat` to Task Scheduler ("At log on").

## 6. Let the headsets reach it (HTTPS)

The headsets need an HTTPS address. The machine is already on Tailscale, so use Tailscale Funnel on a spare port (443 may already be serving the chat model):

```bash
tailscale funnel --bg --https=8443 8787
```

Check the exact form with `tailscale funnel --help` for your Tailscale version. Funnel must be allowed for this machine in the Tailscale admin console. The builder is then at:

https://lsctdscoma003.tailfeee99.ts.net:8443/builder.html

and the headset links the builder gives you start with that address. Funnel makes the server reachable from the internet, so keep `adminKey` set (and `accessKey` if you like).

## Checking it works

1. Builder → open **Sara** → **Preview voice**: you should hear idayu speak Malay.
2. Builder → **Test by text**: Sara replies in Malay.
3. Open a session link on a computer with a microphone, talk, and check what you said appears correctly.
4. Then on one headset, as in [unity.md](unity.md).
