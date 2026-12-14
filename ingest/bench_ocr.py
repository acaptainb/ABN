"""Measure the document reader on known documents.

  python -m ingest.bench_ocr                    24 made-up documents in six conditions (nothing private, nothing saved)
  python -m ingest.bench_ocr --real DIR         your own: each file next to NAME.truth.json, e.g. {"load_number": "TB-55012", "rate_total": 2450.0}
  … --model                                     also ask the local AI (OLLAMA_MODEL) and score its answers; slow
  … --out DIR                                   write the made-up documents there to look at

A field counts as read when its exact value is in the text (spaces and case aside). Keep real documents under private/: git ignores it.
"""
from __future__ import annotations

import argparse
import io
import json
import mimetypes
import random
import re
import sys
import time
from pathlib import Path

from . import ocr

CONDITIONS = ("digital", "scan", "fax", "thermal", "photo", "blurry")


def _docs() -> list[dict]:
    """Four kinds of paper; every value is invented."""
    return [
        {"kind": "rate_confirmation", "title": "RATE CONFIRMATION", "truth": {"load_number": "TB-55012", "rate_total": "2,450.00", "temp": "-10", "mc": "900123", "weight": "41,250"},
         "lines": ["Example Freight Brokers Inc.   MC# 900123", "Load #: TB-55012        PO: 4471902", "Equipment: 53 ft Reefer   Set temp: -10 F continuous   Pre-cool required",
                   "Commodity: Frozen poultry        Weight: 41,250 lbs", "PICKUP   Prairie Cold Storage, Joliet, IL 60436   12/14/2026 08:00",
                   "DELIVERY  Lone Star Foods DC, Dallas, TX 75212   12/16/2026 06:30", "Linehaul                                  $2,200.00", "Fuel surcharge                              $250.00", "Total carrier pay                         $2,450.00"]},
        {"kind": "bol", "title": "BILL OF LADING", "truth": {"load_number": "TB-55012", "seal": "SL0048213", "pieces": "1,056", "weight": "41,250"},
         "lines": ["Shipper: Prairie Cold Storage, Joliet, IL", "Consignee: Lone Star Foods DC, Dallas, TX", "Load: TB-55012      Seal: SL0048213", "Pieces: 1,056 cases      Weight: 41,250 lbs",
                   "Received in good order by: ______________________", "Date: 12/16/2026    Time in 06:10    Time out 08:45"]},
        {"kind": "lumper_receipt", "title": "UNLOADING RECEIPT", "truth": {"receipt": "77120934", "amount": "185.00", "load_number": "TB-55012"},
         "lines": ["Dockside Unloading Services", "Receipt no. 77120934", "Date 12/16/2026  07:52", "Load TB-55012   Door 14", "Unload 22 pallets", "TOTAL PAID   $185.00", "Paid by: driver - money code"]},
        {"kind": "remittance", "title": "REMITTANCE ADVICE", "truth": {"inv1": "INV-1042", "amt1": "2,450.00", "inv2": "INV-1047", "amt2": "3,115.50", "total": "5,565.50"},
         "lines": ["Example Freight Brokers Inc.", "Invoice      Load         Amount", "INV-1042     TB-55012     $2,450.00", "INV-1047     TB-55077     $3,115.50", "Total paid by ACH 12/30/2026     $5,565.50"]},
    ]


def _font(size: int):
    from PIL import ImageFont
    return ImageFont.load_default(size)


def _draw(doc: dict, size: int = 30):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (1700, 260 + 75 * len(doc["lines"]) + 160), "white")
    d = ImageDraw.Draw(img)
    d.text((110, 90), doc["title"], fill="black", font=_font(50))
    for i, line in enumerate(doc["lines"]):
        d.text((110, 210 + 75 * i), line, fill="black", font=_font(size))
    return img


def _digital_pdf(doc: dict) -> bytes:
    esc = lambda s: s.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")  # noqa: E731
    body = "BT /F1 11 Tf 50 740 Td 18 TL " + " ".join(f"({esc(t)}) Tj T*" for t in [doc["title"], *doc["lines"]]) + " ET"
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            f"<< /Length {len(body)} >>\nstream\n{body}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, at = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        at.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode("latin-1")
    xref = len(out)
    return out + (f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n" + "".join(f"{a:010d} 00000 n \n" for a in at)
                  + f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").encode()


def make(doc: dict, condition: str, rnd: random.Random) -> tuple[bytes, str]:
    """(file, mime) of one document in one condition."""
    from PIL import Image, ImageEnhance, ImageFilter
    if condition == "digital":
        return _digital_pdf(doc), "application/pdf"
    img = _draw(doc)
    out = io.BytesIO()

    def noisy(im, amount: int):
        return Image.blend(im, Image.effect_noise(im.size, amount * 4).convert("RGB"), amount / 255)
    if condition in ("scan", "fax"):
        img = img.rotate(rnd.uniform(-1.2, 1.2), expand=True, fillcolor="white", resample=Image.Resampling.BICUBIC)
        if condition == "fax":       # 100 dpi, pure black and white
            img = img.resize((img.width // 2, img.height // 2)).convert("1").convert("RGB")
        img.save(out, "PDF", resolution=200 if condition == "scan" else 100)
        return out.getvalue(), "application/pdf"
    if condition == "thermal":       # faded print on grey paper
        img = noisy(ImageEnhance.Contrast(img).enhance(0.35), 18)
    else:                            # phone on the dashboard: crooked, uneven light, a table around the page
        w, h = img.size
        quad = [rnd.uniform(-60, 0), rnd.uniform(-60, 0), rnd.uniform(-60, 0), h + rnd.uniform(0, 60), w + rnd.uniform(0, 60), h + rnd.uniform(0, 60), w + rnd.uniform(0, 60), rnd.uniform(-60, 0)]
        img = img.transform((w, h), Image.Transform.QUAD, quad, resample=Image.Resampling.BICUBIC, fillcolor=(96, 74, 52))
        img = img.rotate(rnd.uniform(-4, 4), expand=True, fillcolor=(96, 74, 52), resample=Image.Resampling.BICUBIC)
        img = noisy(Image.blend(img, Image.linear_gradient("L").resize(img.size).convert("RGB"), 0.25), 8)
        if condition == "blurry":
            img = img.filter(ImageFilter.GaussianBlur(4.5))
    img.save(out, "JPEG", quality=80)
    return out.getvalue(), "image/jpeg"


def _norm(s) -> str:
    return re.sub(r"[^a-z0-9.$-]", "", str(s).lower())


def _found(value, text: str) -> bool:
    if isinstance(value, float):
        return any(_norm(v) in text for v in (f"{value:,.2f}", f"{value:.2f}", f"{value:g}"))
    return _norm(value) in text or _norm(str(value).replace(",", "")) in text.replace(",", "")


def _ask_model(data: bytes, mime: str, name: str) -> str:
    from .ai_client import Attachment, structured
    from .reader import PROMPT, SCHEMA, SYSTEM
    return json.dumps(structured(SYSTEM, PROMPT, SCHEMA, [Attachment(name=name, mime=mime, data=data)])[0])


def run(cases: list[dict], model: bool) -> dict:
    """cases: group, name, data, mime, truth."""
    groups: dict[str, dict] = {}
    for c in cases:
        t0 = time.perf_counter()
        r = ocr.read(c["data"], c["mime"])
        took = time.perf_counter() - t0
        g = groups.setdefault(c["group"], {"docs": 0, "fields": 0, "read": 0, "vision": 0, "seconds": 0.0, "confidence": [], "missed": []})
        text = _norm(r.text)
        missed = [k for k, v in c["truth"].items() if not _found(v, text)]
        g["docs"] += 1
        g["fields"] += len(c["truth"])
        g["read"] += len(c["truth"]) - len(missed)
        g["vision"] += r.needs_vision
        g["seconds"] += took
        g["missed"] += [f"{c['name']}: {k}" for k in missed]
        if r.confidence is not None:
            g["confidence"].append(r.confidence)
        if model:
            t0 = time.perf_counter()
            try:
                answer = _norm(_ask_model(c["data"], c["mime"], c["name"]).replace(",", ""))
                wrong = [k for k, v in c["truth"].items() if _norm(re.sub(r"(\.\d)0$|\.00$", r"\1", str(v).replace(",", ""))) not in answer]
                right = len(c["truth"]) - len(wrong)
                g["missed"] += [f"{c['name']}: AI answer lacks {k}" for k in wrong]
            except Exception as e:  # noqa: BLE001
                right = 0
                g["missed"].append(f"{c['name']}: AI failed ({str(e)[:80]})")
            g["ai_right"] = g.get("ai_right", 0) + right
            g["ai_seconds"] = g.get("ai_seconds", 0.0) + time.perf_counter() - t0
    return groups


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="ingest.bench_ocr")
    p.add_argument("--real", type=Path)
    p.add_argument("--model", action="store_true")
    p.add_argument("--out", type=Path)
    p.add_argument("--only", choices=CONDITIONS)
    a = p.parse_args(argv)
    cases = []
    if a.real:
        for truth in sorted(a.real.rglob("*.truth.json")):
            f = truth.with_name(truth.name[: -len(".truth.json")])
            f = f if f.is_file() else next((x for x in sorted(truth.parent.glob(f.name + ".*")) if x != truth), None)
            if f is None:
                print(f"no document for {truth.name}", file=sys.stderr)
                continue
            cases.append({"group": f.suffix.lstrip(".").lower(), "name": f.name, "data": f.read_bytes(), "mime": mimetypes.guess_type(f.name)[0] or "", "truth": json.loads(truth.read_text())})
    else:
        rnd = random.Random(7)
        for cond in [a.only] if a.only else CONDITIONS:
            for d in _docs():
                data, mime = make(d, cond, rnd)
                name = f"{d['kind']}-{cond}.{'pdf' if mime == 'application/pdf' else 'jpg'}"
                cases.append({"group": cond, "name": name, "data": data, "mime": mime, "truth": d["truth"]})
                if a.out:
                    a.out.mkdir(parents=True, exist_ok=True)
                    (a.out / name).write_bytes(data)
    if not cases:
        print("no documents found", file=sys.stderr)
        return 1
    ocr.read(*make(_docs()[0], "scan", random.Random(0)))      # load the model before timing
    groups = run(cases, a.model)
    print(f"{'group':<10}{'docs':>5}{'fields read':>13}{'confidence':>12}{'to vision':>11}{'s/doc':>8}" + (f"{'AI right':>10}{'AI s/doc':>10}" if a.model else ""))
    for name, g in groups.items():
        conf = f"{min(g['confidence']):.2f}" if g["confidence"] else "—"
        print(f"{name:<10}{g['docs']:>5}{g['read']:>8}/{g['fields']:<4}{conf:>12}{g['vision']:>11}{g['seconds'] / g['docs']:>8.2f}"
              + (f"{g['ai_right']:>6}/{g['fields']:<3}{g['ai_seconds'] / g['docs']:>10.1f}" if a.model else ""))
    for g in groups.values():
        for m in g["missed"]:
            print("  missed", m)
    return 0


if __name__ == "__main__":
    sys.exit(main())
