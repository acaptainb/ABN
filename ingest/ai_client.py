"""Ask the local AI model for structured JSON. 100% local — no cloud AI (owner decision, rev 2).

  OLLAMA_MODEL     the single local model, e.g. qwen2.5vl:7b or qwen3-vl:8b (vision models read photos/scans)
  OLLAMA_URL       default http://127.0.0.1:11434 (Ollama on the same machine)
  OLLAMA_NUM_CTX   context window, default 16384 (16K–32K fits a 7–9B model in 16 GB VRAM)
  OLLAMA_KEEP_ALIVE how long the model stays loaded, default 24h (the server runs 24/7)
  ABN_AI_PROVIDER=fixture  tests and the DEMO only → saved JSON answers, no model involved

Photos and scanned pages: the images go to the vision model, and local OCR (Tesseract, or
Docling when installed and ABN_OCR=docling) adds a text layer so the code checks can confirm
every quote the model used really is on the page.
"""
from __future__ import annotations

import base64
import io
import json
import os
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.request
from dataclasses import dataclass, field


@dataclass
class Attachment:
    name: str
    mime: str
    data: bytes
    text: str = ""                     # text layer (PDF text, or OCR of a photo/scan)
    images: list[bytes] = field(default_factory=list)   # page images for the vision model


class AINotConfigured(Exception):
    pass


def provider() -> tuple[str, str]:
    if os.environ.get("ABN_AI_PROVIDER") == "fixture":
        return "fixture", "fixture"
    model = os.environ.get("OLLAMA_MODEL")
    if not model:
        raise AINotConfigured("Local AI isn't set up yet: install Ollama, pull one model, and set OLLAMA_MODEL")
    return "ollama", model


# ───────────── pages → images + OCR text (all local) ─────────────
def _pdf_page_images(data: bytes, limit: int = 4) -> list[bytes]:
    """Scanned PDFs are usually one picture per page: take those pictures (no extra software needed)."""
    from pypdf import PdfReader
    out: list[bytes] = []
    try:
        for page in PdfReader(io.BytesIO(data)).pages[:limit]:
            imgs = sorted(page.images, key=lambda i: len(i.data), reverse=True)
            if imgs:
                out.append(imgs[0].data)
    except Exception:  # noqa: BLE001 — unreadable PDF: no images
        return []
    return out


def ocr(image: bytes) -> str:
    """Local OCR of one image. Docling when chosen and installed, otherwise Tesseract if present."""
    if os.environ.get("ABN_OCR") == "docling":
        try:
            from docling.document_converter import DocumentConverter  # type: ignore[import-not-found]
            with tempfile.NamedTemporaryFile(suffix=".png") as f:
                f.write(image)
                f.flush()
                return DocumentConverter().convert(f.name).document.export_to_markdown()
        except ImportError:
            pass
    exe = shutil.which("tesseract")
    if not exe:
        return ""
    try:
        r = subprocess.run([exe, "stdin", "stdout", "--psm", "4"], input=image, capture_output=True, timeout=120)
        return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def prepare(a: Attachment) -> Attachment:
    """Make sure the model and the checks have something to read: images for photos/scans, OCR text when there's no text layer."""
    if a.mime.startswith("image/") and not a.images:
        a.images = [a.data]
    elif a.mime == "application/pdf" and len(a.text.strip()) < 40 and not a.images:
        a.images = _pdf_page_images(a.data)
    if len(a.text.strip()) < 40 and a.images:
        a.text = "\n\n".join(t for t in (ocr(i) for i in a.images) if t.strip())
    return a


def structured(system: str, prompt: str, schema: dict, attachments: list[Attachment]) -> tuple[dict, str, str]:
    """Returns (json, provider, model)."""
    prov, model = provider()
    if prov == "fixture":
        return _fixture(attachments, prompt), prov, model
    return _ollama(model, system, prompt, schema, [prepare(a) for a in attachments]), prov, model


def _ollama(model: str, system: str, prompt: str, schema: dict, attachments: list[Attachment]) -> dict:
    url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    docs = "\n\n".join(f"--- attachment {a.name} (text layer / OCR) ---\n{a.text[:40000]}" for a in attachments if a.text.strip())
    images = [base64.b64encode(i).decode() for a in attachments for i in a.images][:6]
    if attachments and not docs and not images:
        raise RuntimeError("Nothing readable in this document (no text layer and no page images)")
    user: dict = {"role": "user", "content": f"{docs}\n\n{prompt}".strip()}
    if images:
        user["images"] = images
    body = {"model": model, "stream": False, "format": schema, "think": os.environ.get("OLLAMA_THINK") == "1", "keep_alive": os.environ.get("OLLAMA_KEEP_ALIVE", "24h"),
            "options": {"temperature": 0, "num_ctx": int(os.environ.get("OLLAMA_NUM_CTX", "16384")),
                        "num_predict": int(os.environ.get("OLLAMA_NUM_PREDICT", "6000"))},   # hard cap: a looping model can't run forever
            "messages": [{"role": "system", "content": system}, user]}
    req = urllib.request.Request(f"{url}/api/chat", data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=900) as r:
            out = json.loads(r.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        if images and "image" in detail.lower():
            raise RuntimeError(f"The local model '{model}' can't read images — use a vision model (e.g. qwen2.5vl:7b)") from e
        raise RuntimeError(f"Local AI error {e.code}: {detail}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Local AI isn't running at {url} (start Ollama)") from e
    if out.get("done_reason") == "length":
        raise RuntimeError("The local AI's answer was cut off (too long) — try again or use a larger OLLAMA_NUM_PREDICT")
    return json.loads(out["message"]["content"])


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
