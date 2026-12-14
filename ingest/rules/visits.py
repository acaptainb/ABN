"""Sales that belong to one stop: a pump limit or a second tank makes two or three sales within minutes at the same station."""
from __future__ import annotations

from datetime import timedelta

from ..common import CENTRAL

NEAR = timedelta(minutes=45)


def date_only(f: dict) -> bool:
    """The file had no time (stored as midnight company time): nothing can be said about minutes or hours."""
    t = f["ts"].astimezone(CENTRAL)
    return (t.hour, t.minute, t.second) == (0, 0, 0)


def _place(f: dict) -> str | None:
    return (f.get("merchant") or f.get("city") or "").strip().lower() or None


def visits(fills: list[dict]) -> dict[int, list[list[dict]]]:
    """truck → its diesel stops in order, each with its sales."""
    out: dict[int, list[list[dict]]] = {}
    for f in sorted(fills, key=lambda x: x["ts"]):
        if f["product"] != "diesel" or f["truck_id"] is None:
            continue
        stops = out.setdefault(f["truck_id"], [])
        last = stops[-1][-1] if stops else None
        if last and not date_only(f) and not date_only(last) and f["ts"] - last["ts"] <= NEAR and _place(f) and _place(f) == _place(last):
            stops[-1].append(f)
        else:
            stops.append([f])
    return out
