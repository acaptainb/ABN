"""One way to ask an AI model for structured JSON, whichever model is configured.

  ABN_AI_PROVIDER=anthropic  (needs ANTHROPIC_API_KEY)   → Claude, PDFs and photos read directly
  ABN_AI_PROVIDER=ollama     (needs OLLAMA_URL)          → local model, text only (PDF text layer)
  ABN_AI_PROVIDER=fixture    (tests and the DEMO only)   → returns a saved JSON answer, no AI involved
  ABN_AI_PROVIDER=auto       → anthropic if a key is set, else ollama if a URL is set
"""
from __future__ import annotations

import base64
import json
import os
import urllib.request
from dataclasses import dataclass


@dataclass
class Attachment:
    name: str
    mime: str
    data: bytes
    text: str = ""          # text layer if any (PDF/plain text)


class AINotConfigured(Exception):
    pass


def provider() -> tuple[str, str]:
    pref = os.environ.get("ABN_AI_PROVIDER", "auto")
    if pref == "fixture":
        return "fixture", "fixture"
    if pref in ("anthropic", "auto") and os.environ.get("ANTHROPIC_API_KEY"):
        return "anthropic", os.environ.get("ABN_AI_MODEL", "claude-opus-5-5")
    if pref in ("ollama", "auto") and os.environ.get("OLLAMA_URL"):
        return "ollama", os.environ.get("OLLAMA_MODEL", "gpt-oss:20b")
    raise AINotConfigured("No AI configured: set ANTHROPIC_API_KEY, or OLLAMA_URL + OLLAMA_MODEL")


def structured(system: str, prompt: str, schema: dict, attachments: list[Attachment]) -> tuple[dict, str, str]:
    """Returns (json, provider, model)."""
    prov, model = provider()
    if prov == "fixture":
        return _fixture(attachments, prompt), prov, model
    if prov == "anthropic":
        return _anthropic(model, system, prompt, schema, attachments), prov, model
    return _ollama(model, system, prompt, schema, attachments), prov, model


def _anthropic(model: str, system: str, prompt: str, schema: dict, attachments: list[Attachment]) -> dict:
    import anthropic
    client = anthropic.Anthropic()
    content: list[dict] = []
    for a in attachments[:8]:
        b64 = base64.standard_b64encode(a.data).decode()
        if a.mime == "application/pdf":
            content.append({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": b64}, "title": a.name})
        elif a.mime in ("image/png", "image/jpeg", "image/gif", "image/webp"):
            content.append({"type": "image", "source": {"type": "base64", "media_type": a.mime, "data": b64}})
        elif a.text:
            content.append({"type": "text", "text": f"--- attachment {a.name} ---\n{a.text[:60000]}"})
    content.append({"type": "text", "text": prompt})
    response = client.beta.messages.create(
        model=model,
        max_tokens=16000,
        system=system,
        messages=[{"role": "user", "content": content}],
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": schema}},
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
    )
    if response.stop_reason == "refusal":
        raise RuntimeError("The AI declined to read this document")
    if response.stop_reason == "max_tokens":
        raise RuntimeError("The AI's answer was cut off (document too long)")
    text = next(b.text for b in response.content if b.type == "text")
    return json.loads(text)


def _ollama(model: str, system: str, prompt: str, schema: dict, attachments: list[Attachment]) -> dict:
    url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    docs = "\n\n".join(f"--- attachment {a.name} ---\n{a.text[:40000]}" for a in attachments if a.text)
    if attachments and not docs:
        raise RuntimeError("This document has no text layer (scanned/photo); the local model can't read it — use Claude or type it in")
    body = {"model": model, "stream": False, "format": schema, "options": {"temperature": 0},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": f"{docs}\n\n{prompt}"}]}
    req = urllib.request.Request(f"{url}/api/chat", data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=600) as r:
        out = json.loads(r.read())
    return json.loads(out["message"]["content"])


def _fixture(attachments: list[Attachment], prompt: str) -> dict:
    """Saved answers keyed by file name (tests/DEMO). Never used unless ABN_AI_PROVIDER=fixture."""
    folder = os.environ.get("ABN_AI_FIXTURE_DIR", "")
    for a in attachments:
        p = os.path.join(folder, a.name + ".json")
        if os.path.exists(p):
            return json.load(open(p))
    p = os.path.join(folder, "_email.json")
    if os.path.exists(p) and "EMAIL BODY" in prompt:
        return json.load(open(p))
    raise RuntimeError("no fixture for this input")
