"""Local speech server for VR Voice Agent.

Malaysian speech-to-text and Malay/English voices on your own computer, with
OpenAI-compatible endpoints, so the agent server can use it like any other:

  POST /v1/audio/transcriptions   (Whisper fine-tuned on Malaysian speech, by Mesolitica)
  POST /v1/audio/speech           (Malaysian-TTS voices idayu, husein, haqkiem; or Meta MMS Malay)
  GET  /v1/models, /health

Nothing is sent anywhere else. Models are downloaded from Hugging Face the first time.

  python speech/server.py --port 8890

See speech/README.md for setup, model choices and licences.
"""
import argparse
import io
import logging
import re
import threading
import time

import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

log = logging.getLogger("speech")

# Speakers of mesolitica/Malaysian-TTS-*-v1 that suit a Malay conversation.
# (The model also has: singaporean, DisfluencySpeech, singlish-speaker2050, singlish-speaker2202.)
TTS_SPEAKERS = ["idayu", "husein", "haqkiem", "singaporean", "DisfluencySpeech", "singlish-speaker2050", "singlish-speaker2202"]
MMS_VOICE = "mms-zlm"


def pick_device(want):
    import torch
    if want != "auto":
        return want
    if torch.cuda.is_available():  # NVIDIA, or AMD with ROCm on Linux
        return "cuda"
    return "cpu"


def to_mono_16k(data, sr):
    if data.ndim > 1:
        data = data.mean(axis=1)
    data = data.astype(np.float32)
    if sr != 16000:  # linear resampling is fine for speech recognition
        n = int(round(len(data) * 16000 / sr))
        data = np.interp(np.linspace(0, len(data) - 1, n), np.arange(len(data)), data).astype(np.float32)
    return data


def wav_bytes(wave, sr):
    buf = io.BytesIO()
    sf.write(buf, np.clip(wave, -1, 1), sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


class Transcriber:
    """Whisper fine-tuned on Malaysian speech (Malay, English, Manglish)."""

    def __init__(self, model_id, device):
        import torch
        # these models add a "transcribeprecise" task; the tokenizer must know it
        from transformers.models.whisper import tokenization_whisper
        tokenization_whisper.TASK_IDS = ["translate", "transcribe", "transcribeprecise"]
        from transformers import WhisperForConditionalGeneration, WhisperProcessor

        self.torch, self.device = torch, device
        self.dtype = torch.float16 if device == "cuda" else torch.float32
        self.processor = WhisperProcessor.from_pretrained(model_id)
        self.model = WhisperForConditionalGeneration.from_pretrained(model_id, torch_dtype=self.dtype).to(device).eval()
        self.lock = threading.Lock()

    def __call__(self, audio16k, language=None, prompt=None):
        texts = []
        for start in range(0, max(1, len(audio16k)), 16000 * 30):  # Whisper hears 30 seconds at a time
            chunk = audio16k[start:start + 16000 * 30]
            if len(chunk) < 1600:
                continue
            feats = self.processor([chunk], sampling_rate=16000, return_tensors="pt").input_features.to(self.device, self.dtype)
            kw = {"task": "transcribe", "max_new_tokens": 200}
            if language:
                kw["language"] = language
            if prompt:
                kw["prompt_ids"] = self.torch.tensor(self.processor.get_prompt_ids(prompt[:200]), device=self.device)
            with self.lock, self.torch.inference_mode():
                ids = self.model.generate(feats, **kw)
            text = self.processor.batch_decode(ids, skip_special_tokens=True)[0].strip()
            if prompt and text.startswith(prompt[:200].strip()):  # some versions return the prompt too
                text = text[len(prompt[:200].strip()):].strip()
            texts.append(text)
        return " ".join(t for t in texts if t)


class MalaysianTTS:
    """mesolitica Malaysian-TTS: natural Malaysian voices, Malay and English. Faster on a GPU."""

    def __init__(self, model_id, device):
        import torch
        from huggingface_hub import hf_hub_download
        from transformers import AutoModelForCausalLM, AutoTokenizer
        from distilcodec import DistilCodec  # pip install git+https://github.com/mesolitica/DistilCodec

        self.torch, self.device = torch, device
        self.codec = DistilCodec.from_pretrained(
            config_path=hf_hub_download("IDEA-Emdoor/DistilCodec-v1.0", "model_config.json"),
            model_path=hf_hub_download("IDEA-Emdoor/DistilCodec-v1.0", "g_00204000"),
            use_generator=True, is_debug=False).eval()
        self.tok = AutoTokenizer.from_pretrained(model_id)
        dtype = torch.bfloat16 if device == "cuda" else torch.float32
        self.model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype=dtype).to(device).eval()
        self.lock = threading.Lock()
        self.rate = 24000

    def __call__(self, text, speaker):
        prompt = f"<|im_start|>{speaker}: {text}<|speech_start|>"
        inputs = self.tok(prompt, return_tensors="pt", add_special_tokens=False).to(self.device)
        with self.lock, self.torch.inference_mode():
            out = self.model.generate(**inputs, max_new_tokens=1024, temperature=0.7, do_sample=True, repetition_penalty=1.1)
        speech = self.tok.decode(out[0][inputs["input_ids"].shape[1]:])
        codes = [int(n) for n in re.findall(r"speech_(\d+)", speech)]
        if not codes:
            raise RuntimeError("the voice model produced no audio")
        with self.lock, self.torch.inference_mode():
            y = self.codec.decode_from_codes(codes, minus_token_offset=False)
        return y[0, 0].float().cpu().numpy(), self.rate


class MMSTTS:
    """Meta MMS Malay (VITS): small and fast on any CPU; one plainer voice. Licence CC-BY-NC 4.0."""

    def __init__(self, model_id, device):
        import torch
        from transformers import AutoTokenizer, VitsModel

        self.torch, self.device = torch, device
        self.tok = AutoTokenizer.from_pretrained(model_id)
        self.model = VitsModel.from_pretrained(model_id).to(device).eval()
        self.lock = threading.Lock()
        self.rate = self.model.config.sampling_rate

    def __call__(self, text, speed=1.0):
        inputs = self.tok(text.lower(), return_tensors="pt").to(self.device)
        if inputs["input_ids"].shape[1] == 0:
            raise RuntimeError("nothing to say after removing unsupported characters")
        with self.lock, self.torch.inference_mode():
            self.model.speaking_rate = float(speed)
            wave = self.model(**inputs).waveform[0].float().cpu().numpy()
        return wave, self.rate


class Fake:
    """--fake: no models, for testing the plumbing."""
    rate = 16000

    def transcribe(self, audio16k, language=None, prompt=None):
        return "Teks ujian dari pelayan suara." if len(audio16k) > 1600 else ""

    def speak(self, text, *_):
        t = np.arange(int(self.rate * min(3.0, 0.3 + len(text) * 0.03))) / self.rate
        return 0.2 * np.sin(2 * np.pi * 220 * t), self.rate


def build_app(args):
    app = FastAPI(title="VR Voice Agent speech server")
    device = "cpu" if args.fake else pick_device(args.device)
    M = {"stt": None, "tts": None, "mms": None, "errors": {}}
    fake = Fake() if args.fake else None

    def load(name, fn):
        t = time.time()
        try:
            M[name] = fn()
            log.info("loaded %s in %.0f s", name, time.time() - t)
        except Exception as e:  # keep serving what did load
            M["errors"][name] = f"{type(e).__name__}: {e}"
            log.exception("could not load %s", name)

    def load_all():
        if fake:
            return
        if args.stt_model:
            load("stt", lambda: Transcriber(args.stt_model, device))
        if args.tts_model:
            load("tts", lambda: MalaysianTTS(args.tts_model, device))
        if args.mms_model:
            load("mms", lambda: MMSTTS(args.mms_model, device))

    threading.Thread(target=load_all, daemon=True).start()

    def voices():
        v = []
        if fake or M["tts"]:
            v += TTS_SPEAKERS[:3]
        if fake or M["mms"]:
            v.append(MMS_VOICE)
        return v

    @app.get("/health")
    def health():
        return {"ok": True, "device": device, "fake": bool(fake),
                "stt": args.stt_model if (fake or M["stt"]) else None,
                "voices": voices(),
                "loading": [n for n, m in (("stt", args.stt_model), ("tts", args.tts_model), ("mms", args.mms_model))
                            if m and not fake and not M[n] and n not in M["errors"]],
                "errors": M["errors"]}

    @app.get("/v1/models")
    def models():
        ids = [x for x in [args.stt_model, args.tts_model, args.mms_model] if x]
        return {"object": "list", "data": [{"id": i, "object": "model"} for i in ids]}

    @app.post("/v1/audio/transcriptions")
    async def transcriptions(file: UploadFile = File(...), model: str = Form(""), language: str = Form(""),
                             prompt: str = Form(""), response_format: str = Form("json")):
        raw = await file.read()
        try:
            data, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=False)
        except Exception:
            raise HTTPException(415, "Send WAV, FLAC or OGG audio (the talk page sends WAV)")
        audio = to_mono_16k(data, sr)
        if fake:
            text = fake.transcribe(audio)
        else:
            if not M["stt"]:
                raise HTTPException(503, M["errors"].get("stt") or "Speech-to-text model is still loading")
            t = time.time()
            text = M["stt"](audio, language=(language or None), prompt=(prompt or None))
            log.info("transcribed %.1f s of audio in %.1f s: %r", len(audio) / 16000, time.time() - t, text[:80])
        if response_format == "text":
            return Response(text, media_type="text/plain")
        return {"text": text}

    class SpeechReq(BaseModel):
        input: str
        voice: str = "idayu"
        model: str = ""
        speed: float = 1.0
        response_format: str = "wav"

    @app.post("/v1/audio/speech")
    def speech(req: SpeechReq):
        text = req.input.strip()[:600]
        if not text:
            raise HTTPException(400, "No text")
        if req.voice not in TTS_SPEAKERS and req.voice != MMS_VOICE:
            raise HTTPException(400, f'Unknown voice "{req.voice}". Use one of: {", ".join(TTS_SPEAKERS[:3] + [MMS_VOICE])}')
        t = time.time()
        try:
            if fake:
                wave, sr = fake.speak(text)
            elif req.voice == MMS_VOICE:
                if not M["mms"]:
                    raise HTTPException(503, M["errors"].get("mms") or "MMS voice is not loaded (start with --mms-model)")
                wave, sr = M["mms"](text, req.speed)
            else:
                if not M["tts"]:
                    raise HTTPException(503, M["errors"].get("tts") or "Voice model is still loading")
                wave, sr = M["tts"](text, req.voice)
        except HTTPException:
            raise
        except Exception as e:
            log.exception("speech failed")
            raise HTTPException(500, f"Speech failed: {e}")
        log.info("spoke %d chars as %s in %.1f s (%.1f s of audio)", len(text), req.voice, time.time() - t, len(wave) / sr)
        # Always WAV: browsers play it, and it needs no extra encoder.
        return Response(wav_bytes(wave, sr), media_type="audio/wav")

    @app.exception_handler(HTTPException)
    async def http_error(_, e):
        return JSONResponse({"error": e.detail}, status_code=e.status_code)

    return app


def main():
    p = argparse.ArgumentParser(description="Local Malaysian speech server (OpenAI-compatible)")
    p.add_argument("--host", default="127.0.0.1", help="127.0.0.1 = only this computer (the agent server runs here too)")
    p.add_argument("--port", type=int, default=8890)
    p.add_argument("--device", default="auto", help="auto, cpu or cuda")
    p.add_argument("--stt-model", default="mesolitica/malaysian-whisper-small-v3",
                   help="Speech-to-text. Better but slower: mesolitica/Malaysian-whisper-large-v3-turbo-v3. Empty to disable.")
    p.add_argument("--tts-model", default="mesolitica/Malaysian-TTS-0.6B-v1",
                   help="Natural voices (idayu, husein, haqkiem). Larger: mesolitica/Malaysian-TTS-1.7B-v1. Empty to disable.")
    p.add_argument("--mms-model", default="", help="Optional fast CPU voice 'mms-zlm': facebook/mms-tts-zlm (non-commercial licence)")
    p.add_argument("--fake", action="store_true", help="No models; for testing the setup")
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    import uvicorn
    uvicorn.run(build_app(args), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
