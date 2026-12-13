"""Turn any document into text, cheapest way first. All local; the first two tiers use only the CPU.

  Tier 1  digital PDF page with a text layer      → take the text (exact, instant)
  Tier 2  scan, thermal receipt or phone photo    → RapidOCR (PP-OCRv6, the models come with the package)
  Tier 3  tier 2 is unsure, or a signature/damage note matters → also show the page pictures to the vision model

Every page goes through the cheapest tier that works, so a digital rate confirmation with one scanned page costs one OCR.
"""
from __future__ import annotations

import io
import os
import re
import statistics
import threading
from dataclasses import dataclass, field

PAGE_TEXT_MIN = 100        # letters and digits on a PDF page before its text layer is trusted
SURE = 0.88                # average OCR confidence above which the vision model isn't needed
MAX_PAGES = 12             # pages OCR'd per document
VISION_PAGES = 4           # pictures shown to the vision model
DPI = 200
# On these papers the handwriting (signature, "2 cases short") is the point, and OCR can't read it
# (compared without spaces, because OCR sometimes joins words: "BILL OFLADING")
HANDWRITTEN = re.compile(r"proofofdelivery|billoflading|received(ingoodorder)?by|receiver.{0,12}sign|signature|consigneesign|shortage|damage|os&d|refused", re.I)
# A smudge where the minus sign should be ("temp: ·10 F"): -10 and 10 are very different loads
UNCLEAR_TEMP = re.compile(r"temp[a-z]*[^\w\n]{0,4}[^\w\s:;,.()=+\-–−]\s?\d", re.I)
BLURRY = 60                # sharpness below which a photo is hard to read


@dataclass
class Page:
    text: str = ""
    engine: str = ""                   # pdf-text | rapidocr | ''
    confidence: float | None = None    # OCR only
    image: bytes | None = None         # JPEG, upright, sized for the vision model


@dataclass
class Reading:
    pages: list[Page] = field(default_factory=list)
    blur: float | None = None          # photos only: sharpness, see BLURRY
    brightness: float | None = None    # photos only: 0 black … 255 white
    reasons: list[str] = field(default_factory=list)   # why the vision model should look too

    @property
    def text(self) -> str:
        return "\n\n".join(p.text for p in self.pages if p.text.strip())

    @property
    def engine(self) -> str:
        return "+".join(sorted({p.engine for p in self.pages if p.engine}))

    @property
    def confidence(self) -> float | None:
        scores = [p.confidence for p in self.pages if p.confidence is not None]
        return round(min(scores), 3) if scores else None

    @property
    def needs_vision(self) -> bool:
        return bool(self.reasons)

    @property
    def images(self) -> list[bytes]:
        return [p.image for p in self.pages if p.image][:VISION_PAGES]


# ───────────── pictures ─────────────
def load_image(data: bytes):
    """Upright RGB picture (phones store the rotation as a note in the file)."""
    from PIL import Image, ImageOps
    return ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")


def quality(img) -> tuple[float, float]:
    """(sharpness, brightness). Sharpness is the variance of the Laplacian at a fixed width, so phones are comparable. ~10 ms."""
    import cv2
    import numpy as np
    g = cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2GRAY)
    scale = 1000 / max(g.shape)
    if scale < 1:
        g = cv2.resize(g, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    return round(float(cv2.Laplacian(g, cv2.CV_64F).var()), 1), round(float(g.mean()), 1)


def _jpeg(img, longest: int = 1800) -> bytes:
    img = img.copy()
    img.thumbnail((longest, longest))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=88)
    return out.getvalue()


# ───────────── tier 2 ─────────────
_engine = None
_lock = threading.Lock()      # one page at a time: the model is shared and already uses several cores


def _rapid():
    global _engine
    if _engine is None:
        from rapidocr import RapidOCR
        threads = int(os.environ.get("ABN_OCR_THREADS") or max(1, min(6, (os.cpu_count() or 4) // 2)))
        _engine = RapidOCR(params={"Global.log_level": "error", "EngineConfig.onnxruntime.intra_op_num_threads": threads})
    return _engine


def available() -> bool:
    import importlib.util
    return importlib.util.find_spec("rapidocr") is not None


def lines_of(boxes, texts, scores) -> list[str]:
    """Put the boxes back into printed lines: "Linehaul" and "$2,200.00" at the same height belong together."""
    items = []
    for b, t, _ in zip(boxes, texts, scores):
        ys, xs = [float(p[1]) for p in b], [float(p[0]) for p in b]
        items.append(((min(ys) + max(ys)) / 2, min(xs), max(ys) - min(ys), t))
    items.sort()
    rows: list[list[tuple]] = []
    for it in items:
        if rows and abs(it[0] - statistics.mean(x[0] for x in rows[-1])) < 0.5 * min(it[2], rows[-1][-1][2]):
            rows[-1].append(it)
        else:
            rows.append([it])
    return ["  ".join(x[3] for x in sorted(r, key=lambda x: x[1])) for r in rows]


def _ocr_once(img) -> tuple[str, float, bool]:
    import numpy as np
    with _lock:
        r = _rapid()(np.asarray(img)[:, :, ::-1])      # the engine expects BGR
    if r.txts is None or not len(r.txts):
        return "", 0.0, False
    weights = [max(len(t), 1) for t in r.txts]
    conf = sum(s * w for s, w in zip(r.scores, weights)) / sum(weights)
    # Text lines that are mostly taller than wide mean the page lies on its side
    tall = sum(1 for b, t in zip(r.boxes, r.txts) if len(t) > 3 and abs(b[3][1] - b[0][1]) > 1.5 * abs(b[1][0] - b[0][0]))
    return "\n".join(lines_of(r.boxes, r.txts, r.scores)), float(conf), tall > len(r.txts) / 2


def ocr_image(img) -> tuple[str, float, object]:
    """(text, confidence 0–1, the picture the right way up)."""
    text, conf, sideways = _ocr_once(img)
    if sideways:
        tries = [(*_ocr_once(t)[:2], t) for t in (img.rotate(90, expand=True), img.rotate(-90, expand=True))]
        return max(tries, key=lambda x: x[1] * min(len(x[0]), 400))
    return text, conf, img


def _scan(img) -> Page:
    if not available():
        return Page(image=_jpeg(img))
    text, conf, img = ocr_image(img)
    return Page(text, "rapidocr" if text else "", round(conf, 3), _jpeg(img))


# ───────────── whole documents ─────────────
def _render(data: bytes):
    import pypdfium2          # only for pages without a text layer
    return pypdfium2.PdfDocument(data)


def _pdf(data: bytes) -> list[Page]:
    from pypdf import PdfReader
    pages: list[Page] = []
    try:
        reader = PdfReader(io.BytesIO(data))
        texts = []
        for p in reader.pages[:200]:
            try:
                texts.append((p.extract_text() or "").replace("\x00", ""))
            except Exception:  # noqa: BLE001 — damaged page: it will be rendered and read instead
                texts.append("")
    except Exception:  # noqa: BLE001 — pypdf can't open it; the renderer may
        texts = None
    pdf = None
    try:
        count = len(texts) if texts is not None else None
        if count is None:
            pdf = _render(data)
            count = len(pdf)
            texts = [""] * count
        scanned = 0
        for i in range(count):
            if len(re.sub(r"\W", "", texts[i])) >= PAGE_TEXT_MIN:
                pages.append(Page(texts[i], "pdf-text"))
                continue
            if scanned >= MAX_PAGES:
                pages.append(Page(texts[i]))
                continue
            scanned += 1
            pdf = pdf or _render(data)
            page = _scan(pdf[i].render(scale=DPI / 72).to_pil().convert("RGB"))
            if len(page.text) < len(texts[i].strip()):       # a short but real text layer (a cover page) beats nothing
                page.text, page.engine, page.confidence = texts[i], "pdf-text", None
            pages.append(page)
    finally:
        if pdf is not None:
            pdf.close()
    return pages


def read(data: bytes, mime: str) -> Reading:
    """Read a PDF or a picture. Raises when the file can't be opened at all."""
    r = Reading()
    if mime == "application/pdf":
        r.pages = _pdf(data)
    elif mime.startswith("image/"):
        img = load_image(data)
        r.blur, r.brightness = quality(img)
        r.pages = [_scan(img)]
    elif mime.startswith("text/"):
        r.pages = [Page(data.decode("utf-8", "replace"), "text")]
    scanned = [p for p in r.pages if p.image]
    if scanned:
        if any(p.confidence is None and not p.engine for p in scanned):
            r.reasons.append("no OCR text")
        elif r.confidence is not None and r.confidence < SURE:
            r.reasons.append(f"OCR is unsure ({r.confidence:.0%})")
        if r.blur is not None and r.blur < BLURRY:
            r.reasons.append("blurry photo")
        if any(len(re.sub(r"\W", "", p.text)) < 40 for p in scanned):
            r.reasons.append("very little text found")
        if any(UNCLEAR_TEMP.search(p.text) for p in scanned):
            r.reasons.append("temperature sign is unclear")
        if HANDWRITTEN.search(re.sub(r"\s+", "", "".join(p.text for p in scanned))):
            r.reasons.append("signature or delivery notes")
    return r
