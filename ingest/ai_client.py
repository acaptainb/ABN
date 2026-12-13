"""Ask the local AI model for structured JSON. 100% local — no cloud AI (owner decision, rev 2).

  OLLAMA_MODEL     the single local model, e.g. qwen3-vl:8b-instruct (a vision model, so it can look at photos; the "instruct" one doesn't think out loud for minutes)
  OLLAMA_URL       default http://127.0.0.1:11434 (Ollama on the same machine)
  OLLAMA_NUM_CTX   context window, default 16384 (16K–32K fits a 7–9B model in 16 GB VRAM)
  OLLAMA_KEEP_ALIVE how long the model stays loaded, default 24h (the server runs 24/7)
  ABN_AI_PROVIDER=fixture  tests and the DEMO only → saved JSON answers, no model involved

Photos and scanned pages are read on the CPU first (ocr.py). The pictures go to the vision model only when that reading is
unsure or a signature matters, and the code checks confirm that every quote the model used really is on the page.
"""
from __future__ import annotations

import base64
import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass, field


@dataclass
class Attachment:
    name: str
    mime: str
    data: bytes
    text: str = ""                     # digital text, or OCR of a photo/scan
    images: list[bytes] = field(default_factory=list)   # page pictures, only when the vision model should look too
    engine: str = ""                   # how the text was read: pdf-text, rapidocr, pdf-text+rapidocr
    confidence: float | None = None    # OCR confidence of the worst page, 0–1
    blur: float | None = None          # sharpness of a photo
    vision_reasons: list[str] = field(default_factory=list)

    @property
    def engine_used(self) -> str | None:
        return "+".join(x for x in (self.engine, "vision" if self.images else "") if x) or None


class AINotConfigured(Exception):
    pass


def provider() -> tuple[str, str]:
    if os.environ.get("ABN_AI_PROVIDER") == "fixture":
        return "fixture", "fixture"
    model = os.environ.get("OLLAMA_MODEL")
    if not model:
        raise AINotConfigured("Local AI isn't set up yet: install Ollama, pull one model, and set OLLAMA_MODEL")
    return "ollama", model


def prepare(a: Attachment) -> Attachment:
    """Text for the model and the checks (digital text, else OCR); page pictures only when the text alone isn't enough."""
    from . import ocr
    if a.engine or not (a.mime.startswith("image/") or a.mime == "application/pdf"):
        return a
    try:
        r = ocr.read(a.data, a.mime)
    except Exception as e:  # noqa: BLE001 — damaged file: use whatever text was stored before
        a.vision_reasons = [f"couldn't open the file ({type(e).__name__})"]
        return a
    a.text = r.text or a.text
    a.engine, a.confidence, a.blur = r.engine, r.confidence, r.blur
    a.vision_reasons = r.reasons
    a.images = r.images if r.needs_vision else []
    return a


def structured(system: str, prompt: str, schema: dict, attachments: list[Attachment]) -> tuple[dict, str, str]:
    """Returns (json, provider, model)."""
    prov, model = provider()
    if prov == "fixture":
        return _fixture(attachments, prompt), prov, model       # tests/DEMO: the saved answer, no OCR
    return _ollama(model, system, prompt, schema, [prepare(a) for a in attachments]), prov, model


def _ollama(model: str, system: str, prompt: str, schema: dict, attachments: list[Attachment], retry: bool = True) -> dict:
    url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    docs = "\n\n".join(f"--- attachment {a.name} (text layer / OCR) ---\n{a.text[:40000]}" for a in attachments if a.text.strip())
    images = [base64.b64encode(i).decode() for a in attachments for i in a.images][:6]
    if attachments and not docs and not images:
        raise RuntimeError("Nothing readable in this document (no text layer and no page images)")
    user: dict = {"role": "user", "content": f"{docs}\n\n{prompt}".strip()}
    if images:
        user["images"] = images
    limit = int(os.environ.get("OLLAMA_NUM_PREDICT", "2048")) * (1 if retry else 3)
    # the second try must differ: at temperature 0 the same question gets stuck at the same place again
    vary = {"temperature": 0} if retry else {"temperature": 0.2, "repeat_penalty": 1.15, "seed": 7}
    body = {"model": model, "stream": False, "format": schema, "think": os.environ.get("OLLAMA_THINK") == "1", "keep_alive": os.environ.get("OLLAMA_KEEP_ALIVE", "24h"),
            "options": {**vary, "num_ctx": int(os.environ.get("OLLAMA_NUM_CTX", "16384")),
                        "num_predict": limit},   # hard cap: a looping model can't run forever
            "messages": [{"role": "system", "content": system}, user]}
    req = urllib.request.Request(f"{url}/api/chat", data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=900) as r:
            out = json.loads(r.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        if images and "image" in detail.lower():
            raise RuntimeError(f"The local model '{model}' can't read images — use a vision model (e.g. qwen3-vl:8b-instruct)") from e
        if retry and "repeat" in detail.lower():      # the model got stuck repeating itself
            return _ollama(model, system, prompt, schema, attachments, retry=False)
        raise RuntimeError(f"Local AI error {e.code}: {detail}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Local AI isn't running at {url} (start Ollama)") from e
    if out.get("done_reason") == "length":
        if not out["message"]["content"].strip() and out["message"].get("thinking"):      # more room wouldn't help
            raise RuntimeError(f"The local model '{model}' spends its whole answer thinking. Use one that answers directly, e.g. OLLAMA_MODEL=qwen3-vl:8b-instruct")
        if retry:         # a long multi-stop document: once more with room for the whole answer
            return _ollama(model, system, prompt, schema, attachments, retry=False)
        raise RuntimeError("The local AI's answer was cut off (too long) — try again or use a larger OLLAMA_NUM_PREDICT")
    try:
        return json.loads(out["message"]["content"])
    except ValueError:
        if retry:
            return _ollama(model, system, prompt, schema, attachments, retry=False)
        raise RuntimeError("The local AI's answer was damaged. Try again") from None


def _fixture(attachments: list[Attachment], prompt: str) -> dict:
    """Saved answers keyed by file name (tests/DEMO). Never used unless ABN_AI_PROVIDER=fixture."""
    folder = os.environ.get("ABN_AI_FIXTURE_DIR", "")
    for a in attachments:
        p = os.path.join(folder, a.name + ".json")
        if os.path.exists(p):
            with open(p) as f:
                return json.load(f)
    p = os.path.join(folder, "_email.json")
    if os.path.exists(p) and "EMAIL BODY" in prompt:
        with open(p) as f:
            return json.load(f)
    raise RuntimeError("no fixture for this input")
