"""The document reader: which tier reads what. Uses the real OCR models (they come with the package, no download)."""
import io
import random

import pytest

from ingest import ai_client, bench_ocr, ocr
from ingest.ai_client import Attachment, prepare
from ingest.reader import run_checks

pytest.importorskip("rapidocr")
DOCS = {d["kind"]: d for d in bench_ocr._docs()}


def make(kind, condition):
    return bench_ocr.make(DOCS[kind], condition, random.Random(3))


def test_digital_pdf_needs_no_ocr(monkeypatch):
    monkeypatch.setattr(ocr, "ocr_image", lambda img: pytest.fail("a text PDF must not be OCR'd"))
    r = ocr.read(*make("rate_confirmation", "digital"))
    assert r.engine == "pdf-text" and "$2,450.00" in r.text and not r.needs_vision and r.images == []


@pytest.mark.parametrize("condition", ["scan", "fax", "thermal", "photo"])
def test_scans_and_photos_are_read_on_the_cpu(condition):
    r = ocr.read(*make("rate_confirmation", condition))
    text = bench_ocr._norm(r.text)
    missed = [k for k, v in DOCS["rate_confirmation"]["truth"].items() if not bench_ocr._found(v, text)]
    assert r.engine == "rapidocr" and r.confidence > ocr.SURE
    # a fax can smudge the minus sign of "-10 F": then the vision model must be asked
    assert (missed == [] and not r.needs_vision) or (missed == ["temp"] and r.reasons == ["temperature sign is unclear"])
    assert any("Linehaul" in line and "2,200.00" in line for line in r.text.splitlines())      # label and amount stay on one line


@pytest.mark.parametrize("condition", ["scan", "photo"])
def test_delivery_papers_also_go_to_the_vision_model(condition):
    r = ocr.read(*make("bol", condition))
    assert "signature or delivery notes" in r.reasons and len(r.images) == 1


def test_blurry_photo_is_noticed():
    sharp, blurry = ocr.read(*make("lumper_receipt", "photo")), ocr.read(*make("lumper_receipt", "blurry"))
    assert sharp.blur > ocr.BLURRY > blurry.blur and "blurry photo" in blurry.reasons


def test_smudged_minus_sign_is_noticed():
    assert ocr.UNCLEAR_TEMP.search("Set temp: ·10 F")
    for fine in ("Set temp: -10 F", "Temp 34 F", "Temperature: 34-36 F", "temp (F): 10", "Temp = -10"):
        assert not ocr.UNCLEAR_TEMP.search(fine), fine


def test_sideways_photo_is_turned():
    from PIL import Image
    img = Image.open(io.BytesIO(make("lumper_receipt", "thermal")[0])).rotate(90, expand=True)
    out = io.BytesIO()
    img.save(out, "JPEG")
    assert "77120934" in ocr.read(out.getvalue(), "image/jpeg").text


def test_pictures_are_sent_only_when_needed(monkeypatch):
    data, mime = make("rate_confirmation", "scan")
    a = prepare(Attachment("a.pdf", mime, data))
    assert a.images == [] and a.engine_used == "rapidocr"
    data, mime = make("bol", "photo")
    b = prepare(Attachment("b.jpg", mime, data))
    assert len(b.images) == 1 and b.engine_used == "rapidocr+vision" and b.blur
    broken = prepare(Attachment("c.pdf", "application/pdf", b"not a pdf", text="old text"))
    assert broken.text == "old text" and "couldn't open" in broken.vision_reasons[0]


def test_cut_off_answer_is_retried_once_with_more_room(monkeypatch):
    import json
    limits = []

    class Reply(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *a): return None

    def fake(req, timeout):
        limits.append(json.loads(req.data)["options"]["num_predict"])
        done = len(limits) > 1
        return Reply(json.dumps({"done_reason": "stop" if done else "length", "message": {"content": '{"ok": 1}' if done else '{"o'}}).encode())
    monkeypatch.delenv("OLLAMA_NUM_PREDICT", raising=False)
    monkeypatch.setattr(ai_client.urllib.request, "urlopen", fake)
    assert ai_client._ollama("m", "s", "p", {}, []) == {"ok": 1} and limits == [2048, 6144]


def test_model_that_only_thinks_is_named_at_once(monkeypatch):
    import json
    calls = []

    class Reply(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *a): return None

    def fake(req, timeout):
        calls.append(1)
        return Reply(json.dumps({"done_reason": "length", "message": {"content": "", "thinking": "Let me think"}}).encode())
    monkeypatch.setattr(ai_client.urllib.request, "urlopen", fake)
    with pytest.raises(RuntimeError, match="instruct"):
        ai_client._ollama("m", "s", "p", {}, [])
    assert calls == [1]


class NoRows:
    def execute(self, *a):
        return self

    def fetchone(self):
        return None

    def fetchall(self):
        return []


def checks(text="Set temp: -10 F", **x):
    base = {"doc_kind": "rate_confirmation", "evidence": [], "stops": [], "equipment": "Reefer"}
    return {c["name"]: c["ok"] for c in run_checks({**base, **x}, text, NoRows())[0]}


def test_reefer_pod_and_lumper_checks():
    name = "Reefer temperature makes sense"
    assert checks(reefer={"temp_f": -10})[name] is True
    assert checks(reefer={"temp_f": 10}, text="Set temp: 34 F")[name] is False           # not in the document
    assert checks(reefer={"temp_f": 210}, text="210")[name] is False
    assert checks(reefer={"temp_f": 10})[name] is False                                  # the minus sign was lost
    assert checks(reefer={"temp_f": 36}, text="Keep at 34-36 F")[name] is True
    assert checks(reefer={"temp_f": 10}, text="Temp 10 F", commodity="Frozen poultry")["Temperature fits frozen freight"] is False
    assert checks(reefer={"temp_f": None})["Reefer temperature found"] is False
    pod = checks(doc_kind="pod", pod={"signed": True, "signed_by": "J. Doe", "problems": "2 cases short"})
    assert pod["Signed by the receiver"] is True and pod["No shortage or damage noted"] is False
    assert checks(doc_kind="pod", pod={"signed": None})["Signed by the receiver"] is False
    assert checks(doc_kind="lumper_receipt", lumper={"amount": 185.0}, text="TOTAL PAID $185.00")["Lumper amount found"] is True


def test_a_stuck_model_is_asked_once_more_differently(monkeypatch):
    import io
    import json
    import urllib.error

    from ingest import ai_client
    tries = []

    def answer(first):
        def fake(req, timeout):
            tries.append(json.loads(req.data)["options"])
            if len(tries) == 1:
                if first == "repeat":
                    raise urllib.error.HTTPError("u", 500, "x", {}, io.BytesIO(b'{"error":"prediction aborted, token repeat limit reached"}'))
                return io.BytesIO(json.dumps({"message": {"content": '{"ok": '}}).encode())
            return io.BytesIO(json.dumps({"message": {"content": '{"ok": 1}'}}).encode())
        return fake
    for first in ("repeat", "damaged"):
        tries.clear()
        monkeypatch.setattr(ai_client.urllib.request, "urlopen", answer(first))
        assert ai_client._ollama("m", "s", "p", {}, []) == {"ok": 1}
        assert len(tries) == 2 and tries[0]["temperature"] == 0 and tries[1]["temperature"] > 0
