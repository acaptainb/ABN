"""A second rate confirmation for a load we already have: what changed, and applying only the changes a person accepts.

  compare  the AI's reading vs the saved load → [{field, old, new, key, value}], shown as red/green rows
  apply    python -m ingest apply-revision --inbox-id N [--keys revenue_cents,reefer_temp_f]
Rows without a key (a stop added or removed) can't be applied by a button; a person edits the load.
"""
from __future__ import annotations

import json
import re
from datetime import datetime

from .timezones import tz_for

FIELDS = [  # key on loads, label, how to read it from the AI's form
    ("revenue_cents", "Rate", lambda x: round(x["rate_total"] * 100) if x.get("rate_total") else None),
    ("equipment", "Equipment", lambda x: x.get("equipment")),
    ("commodity", "Commodity", lambda x: x.get("commodity")),
    ("weight_lbs", "Weight", lambda x: x.get("weight_lbs")),
    ("reefer_temp_f", "Reefer temperature", lambda x: round(t) if (t := (x.get("reefer") or {}).get("temp_f")) is not None else None),
    ("reefer_mode", "Reefer mode", lambda x: (x.get("reefer") or {}).get("mode")),
]
STOP_TEXT = [("facility", "facility"), ("address", "address"), ("city", "city"), ("state", "state")]
KINDS = {"pickup": "Pickup", "delivery": "Delivery", "stop": "Stop"}


def _plain(v) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(v or "").lower()).strip()


def local_to_instant(text: str | None, state: str | None) -> datetime | None:
    """"2026-12-14T08:00" as printed (the facility's own time) → the real moment. A date without a time (00:00) isn't an appointment."""
    try:
        t = datetime.fromisoformat(text or "")
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=tz_for(state))
    return None if (t.hour, t.minute) == (0, 0) else t


def _show(key: str, v, state=None) -> str:
    if v is None or v == "":
        return "—"
    if key == "revenue_cents":
        return f"${int(v) / 100:,.2f}"
    if key == "reefer_temp_f":
        return f"{int(v)}°F"
    if key == "weight_lbs":
        return f"{float(v):,.0f} lbs"
    if isinstance(v, datetime):
        return f"{v.astimezone(tz_for(state)):%b %d, %H:%M %Z}"
    return str(v)


def compare(load: dict, stops: list[dict], x: dict) -> list[dict]:
    """Only what the new paper states. Something it leaves out isn't a change."""
    out = []
    for key, label, read in FIELDS:
        old, new = load.get(key), read(x)
        if new is None or (_plain(old) == _plain(new) if isinstance(new, str) else old is not None and float(old) == float(new)):
            continue
        out.append({"field": label, "old": _show(key, old), "new": _show(key, new), "key": key, "value": new})

    theirs = x.get("stops") or []
    if theirs and len(theirs) != len(stops):
        route = lambda s: " → ".join(f"{i['city']}, {i['state']}" for i in s)  # noqa: E731
        out.append({"field": "Stops", "old": f"{len(stops)}: {route(stops)}", "new": f"{len(theirs)}: {route(theirs)}", "key": None, "value": None})
        return out              # the stops can't be paired safely
    for mine, new in zip(stops, theirs):
        label = f"{KINDS.get(mine['kind'], 'Stop')} {mine['seq']}"
        if new.get("kind") and new["kind"] != mine["kind"]:
            out.append({"field": label, "old": KINDS.get(mine["kind"], ""), "new": KINDS.get(new["kind"], ""), "key": None, "value": None})
            continue
        for col, name in STOP_TEXT:
            if new.get(col) and _plain(new[col]) != _plain(mine[col]):
                out.append({"field": f"{label} {name}", "old": _show(col, mine[col]), "new": str(new[col]), "key": f"stop:{mine['id']}:{col}", "value": new[col]})
        state = new.get("state") or mine["state"]
        for col, name in (("appt_start", "appointment"), ("appt_end", "appointment end")):
            t = local_to_instant(new.get(col), state)
            if t and t != mine[col]:
                out.append({"field": f"{label} {name}", "old": _show(col, mine[col], mine["state"]), "new": _show(col, t, state), "key": f"stop:{mine['id']}:{col}", "value": t.isoformat()})
    return out


def saved(conn, load_id: int, lock: bool = False) -> tuple[dict, list[dict]]:
    load = conn.execute(f"select * from loads where id = %s{' for update' if lock else ''}", (load_id,)).fetchone()
    return load, conn.execute("select * from load_stops where load_id = %s order by seq", (load_id,)).fetchall()


def apply(conn, inbox_id: int, keys: list[str] | None = None) -> dict:
    """Write the accepted changes. Runs as the person who pressed the button, so their permissions apply."""
    if not conn.execute("select app.can('dispatch.edit') ok").fetchone()["ok"]:
        return {"error": "Your role can't change loads"}
    it = conn.execute("select * from ai_inbox where id = %s for update", (inbox_id,)).fetchone()
    if not it or it["proposal_type"] != "load_revision":
        return {"error": "This isn't a load revision"}
    if it["status"] != "new":
        return {"error": "Already handled"}
    load, stops = saved(conn, it["suggestions"]["existing_load_id"], lock=True)
    if not load:
        return {"error": "The load wasn't found"}
    if load["batch_id"]:
        return {"error": "This load came from an import and can't be edited"}
    shown = {r["key"]: r for r in it["diff_json"] or [] if r["key"]}
    accepted = list(shown) if keys is None else keys
    if unknown := [k for k in accepted if k not in shown]:
        return {"error": f"Not part of this revision: {', '.join(unknown)}"}
    if not accepted:
        return {"error": "Choose at least one change"}
    now = {r["key"]: r for r in compare(load, stops, it["extracted"])}
    if any(k not in now or now[k]["old"] != shown[k]["old"] for k in accepted):
        return {"error": "The load was changed after this was read. Check it and edit the load yourself."}
    if "revenue_cents" in accepted:
        inv = conn.execute("""select i.invoice_number from invoice_lines il join invoices i on i.id = il.invoice_id
                               where il.load_id = %s and i.status <> 'void' limit 1""", (load["id"],)).fetchone()
        if inv:
            return {"error": f"The load is already on invoice {inv['invoice_number']}. Void or correct the invoice first."}

    columns = {k for k, _, _ in FIELDS} | {c for c, _ in STOP_TEXT} | {"appt_start", "appt_end"}
    moved = set()
    for k in accepted:
        col = k.rsplit(":", 1)[-1]
        assert col in columns                      # names come from compare(), never from the request
        if k.startswith("stop:"):
            sid = int(k.split(":")[1])
            conn.execute(f"update load_stops set {col} = %s where id = %s and load_id = %s", (shown[k]["value"], sid, load["id"]))
            if col in dict(STOP_TEXT):
                moved.add(sid)
        else:
            conn.execute(f"update loads set {col} = %s where id = %s", (shown[k]["value"], load["id"]))
            if k == "revenue_cents":
                conn.execute("update loads set rate_con_cents = %s where id = %s", (shown[k]["value"], load["id"]))
    if moved:                                      # the place changed: find it on the map again
        conn.execute("update load_stops set lat = null, lon = null, geocode = null, facility_id = null where id = any(%s)", (list(moved),))
        conn.execute("update loads set route_polyline = null, route_miles = null where id = %s", (load["id"],))
    if any(k.startswith("stop:") for k in accepted):
        conn.execute("""update loads l set
              pu_date = coalesce((select (appt_start at time zone 'America/Chicago')::date from load_stops where load_id = l.id and kind = 'pickup' order by seq limit 1), l.pu_date),
              del_date = coalesce((select (coalesce(appt_end, appt_start) at time zone 'America/Chicago')::date from load_stops where load_id = l.id and kind = 'delivery' order by seq desc limit 1), l.del_date),
              (origin_city, origin_state) = (select city, state from load_stops where load_id = l.id order by seq limit 1),
              (dest_city, dest_state) = (select city, state from load_stops where load_id = l.id order by seq desc limit 1)
            where l.id = %s""", (load["id"],))
    if it["document_id"]:
        conn.execute("update documents set load_id = %s, category = 'load', doc_type = 'rate_con' where id = %s", (load["id"], it["document_id"]))
    text = "; ".join(f"{shown[k]['field']}: {shown[k]['old']} → {shown[k]['new']}" for k in accepted)
    conn.execute("insert into load_events (load_id, kind, body, source) values (%s, 'note', %s, 'email')", (load["id"], f"Revised rate confirmation approved. {text}"[:2000]))
    conn.execute("""update ai_inbox set status = 'approved', result_load_id = %s, result_note = %s, reviewed_by = app.uid(), reviewed_at = now(), updated_at = now()
                     where id = %s""", (load["id"], f"{len(accepted)} of {len(shown)} changes applied", inbox_id))
    conn.commit()
    return {"load_id": load["id"], "applied": accepted, "skipped": [k for k in shown if k not in accepted]}


def dumps(rows: list[dict]) -> str:
    return json.dumps(rows, default=str)
