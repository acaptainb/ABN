import json

from ..common import Mapping, jsonable


def raw(m: Mapping, row: list) -> str:
    """The original row, kept with the record so nothing about the source is lost."""
    return json.dumps(jsonable({h or f"col{i}": (row[i] if i < len(row) else None) for i, h in enumerate(m.headers)}), default=str)


def truck_by_unit(ctx, unit) -> int | None:
    if unit in (None, ""):
        return None
    if isinstance(unit, float) and unit.is_integer():
        unit = int(unit)
    key = ("truck", str(unit).strip().lstrip("0") or "0")
    if key not in ctx.cache:
        r = ctx.conn.execute(
            "select id from trucks where ltrim(unit_no, '0') = %s or eld_device_id = %s or gps_device_id = %s limit 1",
            (key[1], str(unit).strip(), str(unit).strip())).fetchone()
        ctx.cache[key] = r["id"] if r else None
    return ctx.cache[key]
