# Local speech server

Malaysian speech-to-text and Malay/English voices on your own computer. Nothing leaves the machine. It speaks the same OpenAI-compatible API as other speech servers, so the agent server just points at it.

| Job | Default model | Notes |
|---|---|---|
| Speech-to-text | [`mesolitica/malaysian-whisper-small-v3`](https://huggingface.co/mesolitica/malaysian-whisper-small-v3) | Whisper fine-tuned on Malaysian speech: Malay, English and Manglish. Runs on a CPU. More accurate but slower: `--stt-model mesolitica/Malaysian-whisper-large-v3-turbo-v3` |
| Voice | [`mesolitica/Malaysian-TTS-0.6B-v1`](https://huggingface.co/mesolitica/Malaysian-TTS-0.6B-v1) | Natural Malaysian voices **idayu** (female), **husein** and **haqkiem** (male). Speaks Malay and English, and can switch mid-sentence. Best on a GPU. Larger: `--tts-model mesolitica/Malaysian-TTS-1.7B-v1` |
| Voice (optional) | [`facebook/mms-tts-zlm`](https://huggingface.co/facebook/mms-tts-zlm) | Meta MMS Malay, voice name **mms-zlm**. Small and fast on any CPU, but plainer and Malay only. Turn on with `--mms-model facebook/mms-tts-zlm` |

## Licences: check before using in the clinic

- `facebook/mms-tts-zlm` is **CC-BY-NC 4.0**: non-commercial use only.
- The Mesolitica model cards (Malaysian-TTS, malaysian-whisper) don't state a licence. Ask Mesolitica (https://mesolitica.com) for permission for your use before deploying.
- Speakers' voices are real people's voices: don't use them to impersonate anyone.

## Install (Windows, macOS or Linux)

Needs Python 3.10 or newer, and about 6 GB of disk for the models. In the `vr-voice-agent` folder:

```bash
python -m venv .venv
```

Windows:

```bash
.venv\Scripts\activate
```

macOS or Linux:

```bash
source .venv/bin/activate
```

Then:

```bash
pip install -r speech/requirements.txt
```

```bash
python speech/server.py --port 8890
```

The first start downloads the models from Hugging Face. `http://localhost:8890/health` shows what has loaded, and any errors.

Then set the agent server's `server/config.json`:

```json
"stt": { "provider": "openai", "url": "http://localhost:8890/v1/audio/transcriptions", "model": "mesolitica/malaysian-whisper-small-v3" },
"tts": { "url": "http://localhost:8890/v1/audio/speech", "model": "local", "format": "wav" }
```

In the builder, choose **Local voice** and `idayu`, `husein` or `haqkiem`, and use **Preview voice**.

## Speed: test it on the clinic computer

Each reply sentence is turned into speech separately, while the previous one plays. The voice needs to be faster than real time, or there are pauses between sentences.

- **NVIDIA GPU**: install the CUDA build of PyTorch first; everything is fast.
- **AMD GPU**: PyTorch uses AMD GPUs through ROCm on Linux. On Windows it will usually run on the CPU.
- **CPU only**: speech-to-text with the small model takes about a second or two per sentence. The Malaysian-TTS voice may be slower than real time on a CPU; if so, try `--mms-model facebook/mms-tts-zlm` and the `mms-zlm` voice, or run the speech server on a machine with an NVIDIA GPU.

The log shows timings, e.g. `spoke 54 chars as idayu in 1.8 s (3.9 s of audio)`. Speech time shorter than audio length means it keeps up.

## Testing without models

```bash
python speech/server.py --fake
```

returns a test sentence and a tone, to check the connection to the agent server.
