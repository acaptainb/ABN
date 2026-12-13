"""Every importer does the same five things: hash → parse → validate → dedupe → insert (§9).

Preview runs the whole import inside a transaction and rolls it back, so the
counts it shows (new / duplicate / error) are exactly what commit will do.
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path

from psycopg import Connection

from ..common import CENTRAL, Mapping, RowError, data_rows, jsonable, map_columns, read_table


@dataclass
class Context:
    conn: Connection
    account: dict | None = None
    entity_id: int | None = None
    warnings: list[str] = field(default_factory=list)
    cache: dict = field(default_factory=dict)


class Importer:
    source: str = ""
    table: str = ""
    aliases: dict[str, list[str]] = {}
    required: list[str] = []
    needs_account = False
    needs_entity = False

    def mapping(self, rows: list[list], ctx: Context) -> Mapping:
        return map_columns(rows, self.aliases, self.required)

    def parse(self, m: Mapping, row: list, ctx: Context) -> list[dict]:
        """Return the DB rows for one file row (usually one). Raise RowError to reject it."""
        raise NotImplementedError

    def insert(self, ctx: Context, rec: dict, batch_id: int) -> bool:
        """Insert one record; return False when it was a duplicate."""
        rec = {**rec, "batch_id": batch_id}
        cols = list(rec)
        sql = (f"insert into {self.table} ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))}) "
               f"on conflict do nothing returning id")
        cur = ctx.conn.execute(sql, [rec[c] for c in cols])
        return cur.fetchone() is not None

    def finish(self, ctx: Context, batch_id: int, records: list[dict]) -> None:
        """Hook after all rows are inserted (e.g. invoice verification)."""

    def period(self, records: list[dict]) -> tuple[date, date] | None:
        return None


HIDDEN = {"raw", "account_id", "entity_id", "seq", "source", "is_personal", "rate_verified", "has_time", "load_count_in_trip"}


def readable(records: list[dict], conn: Connection) -> list[dict]:
    """The first rows as a person would write them: dollars, truck units, no internal fields, no empty columns."""
    units = {r["id"]: r["unit_no"] for r in conn.execute("select id, unit_no from trucks").fetchall()}
    rows = []
    for rec in records:
        out = {}
        for k, v in rec.items():
            if k in HIDDEN:
                continue
            if k.endswith("_cents"):
                k, v = k[:-6], None if v is None else f"{'-' if v < 0 else ''}${abs(v) / 100:,.2f}"
            elif k == "truck_id":
                k, v = "truck", units.get(v)
            elif isinstance(v, datetime):
                v = v.astimezone(CENTRAL).strftime("%Y-%m-%d %H:%M")
            out["date" if k == "ts" else k.replace("_", " ")] = v
        rows.append(jsonable(out))
    used = {k for r in rows for k, v in r.items() if v not in (None, "")}
    return [{k: v for k, v in r.items() if k in used} for r in rows]


def run_import(imp: Importer, conn: Connection, path: Path, filename: str, mode: str,
               account_id: int | None = None, entity_id: int | None = None) -> dict:
    raw = path.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    dup = conn.execute("select id, imported_at from import_batches where sha256 = %s and voided_at is null", (sha,)).fetchone()
    if dup:
        return {"error": f"This exact file was already imported on {dup['imported_at']:%b %d, %Y}.", "duplicate_of": dup["id"]}

    ctx = Context(conn=conn, entity_id=entity_id)
    if imp.needs_account:
        if not account_id:
            return {"error": "Choose the account this statement belongs to."}
        ctx.account = conn.execute("select * from bank_accounts where id = %s", (account_id,)).fetchone()
        if not ctx.account:
            return {"error": "Account not found."}
    if imp.needs_entity and not entity_id:
        return {"error": "Choose the company these loads belong to."}

    try:
        rows = read_table(path)
    except RowError as e:
        return {"error": str(e)}
    m = imp.mapping(rows, ctx)
    result: dict = {"mode": mode, "source": imp.source, "mapping": m.described(), "missing": m.missing}
    if m.missing:
        result.update(error=f"Couldn't find required column(s): {', '.join(m.missing)}. Check the file is the right export.",
                      row_count=0, inserted=0, duplicates=0, errors=0)
        return result

    records: list[tuple[int, dict]] = []
    errors: list[dict] = []
    for line, row in data_rows(rows, m):
        try:
            for rec in imp.parse(m, row, ctx):
                records.append((line, rec))
        except RowError as e:
            errors.append({"row": line, "error": str(e)})

    batch = conn.execute(
        """insert into import_batches (source, filename, sha256, account_id, imported_by, stored_path)
           values (%s, %s, %s, %s, app.uid(), %s) returning id""",
        (imp.source, filename, sha, account_id, str(path)),
    ).fetchone()
    inserted = duplicates = 0
    for line, rec in records:
        conn.execute("savepoint r")
        try:
            if imp.insert(ctx, rec, batch["id"]):
                inserted += 1
            else:
                duplicates += 1
            conn.execute("release savepoint r")
        except Exception as e:  # constraint violations become row errors, not a failed import
            conn.execute("rollback to savepoint r")
            msg = str(e).split("\n")[0]
            errors.append({"row": line, "error": msg})
    imp.finish(ctx, batch["id"], [r for _, r in records])

    per = imp.period([r for _, r in records])
    conn.execute(
        """update import_batches set row_count = %s, inserted = %s, duplicates = %s, errors = %s,
                  error_rows = %s::jsonb, period_start = %s, period_end = %s where id = %s""",
        (len(records) + len(errors), inserted, duplicates, len(errors),
         __import__("json").dumps(errors[:1000]), per[0] if per else None, per[1] if per else None, batch["id"]),
    )
    resolved = conn.execute("select app.resolve_all() r").fetchone()["r"]
    result.update(row_count=len(records) + len(errors), inserted=inserted, duplicates=duplicates, errors=len(errors),
                  error_rows=errors[:200], warnings=ctx.warnings[:50], batch_id=batch["id"], resolved=resolved,
                  preview=readable([r for _, r in records[:20]], conn),
                  period=[per[0].isoformat(), per[1].isoformat()] if per else None)
    if mode == "commit":
        conn.commit()
    else:
        conn.rollback()
        result.pop("batch_id")
    return result
