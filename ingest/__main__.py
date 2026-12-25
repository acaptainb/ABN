"""ABN command line. Prints one JSON object on the last line (the web app reads it).

  python -m ingest import <source> <file> [--mode preview|commit] [--account-id N] [--entity-id N]
  python -m ingest rules --month YYYY-MM
  python -m ingest settlements --entity-id N --start YYYY-MM-DD --end YYYY-MM-DD
  python -m ingest resolve
  python -m ingest match-deposits [--bank-tx-id N]
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

from .db import connect


def check_email(conn, from_dir: str | None, days: int) -> dict:
    """"Check email now". Mailbox passwords are readable only by the worker acting for the company's owner, so this does exactly
    what the scheduled check does, for the company of the person who pressed the button. The password is never shown to them."""
    from .mail import run as mail_run
    if from_dir:
        return mail_run(conn, from_dir, days)
    me = conn.execute("select app.org_id() org, app.can('dispatch.edit', 'finance.edit', 'settings.manage') ok").fetchone()
    if not me["ok"]:
        return {"error": "Your role can't check email"}
    auto = conn.execute("select user_id from app.automation_users() where org_id = %s", (me["org"],)).fetchone()
    conn.commit()
    if not auto:
        return {"error": "This company has no active owner account to read its mailboxes"}
    with connect(auto["user_id"]) as worker:
        worker.execute("select set_config('app.worker', '1', false)")
        worker.commit()
        return mail_run(worker, None, days)


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="ingest")
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("import")
    i.add_argument("source")
    i.add_argument("file")
    i.add_argument("--filename")
    i.add_argument("--mode", default="preview", choices=["preview", "commit"])
    i.add_argument("--account-id", type=int)
    i.add_argument("--entity-id", type=int)
    r = sub.add_parser("rules")
    r.add_argument("--month", required=True)
    s = sub.add_parser("settlements")
    s.add_argument("--entity-id", type=int, required=True)
    s.add_argument("--start", required=True)
    s.add_argument("--end", required=True)
    sub.add_parser("resolve")
    em = sub.add_parser("email")
    em.add_argument("--from-dir")
    em.add_argument("--days", type=int, default=3)
    rd = sub.add_parser("read-doc")
    rd.add_argument("--id", type=int, required=True)
    sc = sub.add_parser("search-chunks")
    sc.add_argument("--query", required=True)
    sc.add_argument("--truck")
    sc.add_argument("--person")
    sc.add_argument("--kind", choices=["document", "email", "load_note", "telegram"])
    dt = sub.add_parser("doctext")
    dt.add_argument("--id", type=int)
    md = sub.add_parser("match-deposits")
    md.add_argument("--bank-tx-id", type=int)
    ar = sub.add_parser("apply-revision")
    ar.add_argument("--inbox-id", type=int, required=True)
    ar.add_argument("--keys")
    bp = sub.add_parser("billing-packet")
    bp.add_argument("--invoice-id", type=int, required=True)
    bp.add_argument("--out")
    bp.add_argument("--draft", action="store_true")
    ce = sub.add_parser("customer-email")
    ce.add_argument("--id", type=int, required=True)
    ce.add_argument("--kind", choices=["invoice", "portal"], required=True)
    ce.add_argument("--draft", action="store_true")
    bm = sub.add_parser("broker-email")
    bm.add_argument("--load-id", type=int, required=True)
    bm.add_argument("--kind", choices=["status", "late", "detention", "pod"], required=True)
    bm.add_argument("--draft", action="store_true")
    rp = sub.add_parser("report")
    rp.add_argument("--id", type=int, required=True)
    rp.add_argument("--out", required=True)
    th = sub.add_parser("telegram-import")        # the old group chat, exported from Telegram Desktop
    th.add_argument("path")
    th.add_argument("--mode", default="preview", choices=["preview", "commit"])
    sub.add_parser("telegram-link")               # driver, truck and load of every saved message, again
    tt = sub.add_parser("telegram-training")
    tt.add_argument("--out", required=True)
    sub.add_parser("worker")
    sub.add_parser("samsara-fake")
    sh = sub.add_parser("samsara-history")
    sh.add_argument("--from", dest="start", required=True)
    sh.add_argument("--to", dest="end", required=True)
    sh.add_argument("--truck")
    sub.add_parser("telegram")      # the Telegram bot alone (the worker runs it too)
    sub.add_parser("ai-queue")      # run queued AI jobs now
    sub.add_parser("fleet-list-template")
    a = p.parse_args(argv)
    if a.cmd == "worker":           # long-running; no single user, logs to stderr
        from .worker import main as worker_main
        return worker_main()
    if a.cmd == "samsara-fake":
        from .samsara_fake import main as fake_main
        return fake_main()
    if a.cmd == "samsara-history":
        from .samsara import history_cmd
        out = history_cmd(date.fromisoformat(a.start), date.fromisoformat(a.end), a.truck)
        print(json.dumps(out, default=str))
        return 0 if "error" not in out else 1
    if a.cmd == "telegram":
        from .telegram_bot import run_forever
        from .worker import heartbeat
        run_forever(heartbeat)
        return 0
    if a.cmd == "ai-queue":
        from .worker import drain_ai_queue
        print(json.dumps(drain_ai_queue()))
        return 0

    try:
        with connect() as conn:
            if a.cmd == "import":
                if a.source == "fleet_list":
                    from .importers.fleet_list import run_fleet_list
                    out = run_fleet_list(conn, Path(a.file), a.mode)
                    if a.mode == "preview" or out.get("error"):
                        conn.rollback()
                else:
                    from .importers import IMPORTERS
                    from .importers.base import run_import
                    if a.source not in IMPORTERS:
                        out = {"error": f"unknown source {a.source}"}
                    else:
                        out = run_import(IMPORTERS[a.source](), conn, Path(a.file), a.filename or Path(a.file).name, a.mode,
                                         account_id=a.account_id, entity_id=a.entity_id)
            elif a.cmd == "fleet-list-template":
                import base64
                from .importers.fleet_list import build_template_bytes
                out = {"filename": "abn-fleet-list.xlsx", "base64": base64.b64encode(build_template_bytes(conn)).decode("ascii")}
            elif a.cmd == "telegram-import":
                from .telegram_history import NotAnExport, run as telegram_import
                try:
                    out = telegram_import(conn, Path(a.path), a.mode)
                except NotAnExport as e:
                    out = {"error": str(e)}
            elif a.cmd == "telegram-link":
                from .telegram_history import link
                out = {"linked": link(conn)}
                conn.commit()
            elif a.cmd == "telegram-training":
                from .telegram_brain import training_file
                out = training_file(conn, Path(a.out))
            elif a.cmd == "rules":
                from .rules import run_rules
                out = run_rules(conn, a.month)
            elif a.cmd == "settlements":
                from .settlements.runner import draft_run
                out = draft_run(conn, a.entity_id, date.fromisoformat(a.start), date.fromisoformat(a.end))
            elif a.cmd == "email":
                out = check_email(conn, a.from_dir, a.days)
            elif a.cmd == "match-deposits":
                from .matching import run as match_deposits
                out = match_deposits(conn, a.bank_tx_id)
            elif a.cmd == "apply-revision":
                from .revisions import apply
                out = apply(conn, a.inbox_id, a.keys.split(",") if a.keys else None)
            elif a.cmd == "billing-packet":
                from .billing import run as billing
                out = billing(conn, a.invoice_id, a.out, a.draft)
            elif a.cmd == "customer-email":
                from .broker_mail import customer_run
                out = customer_run(conn, a.kind, a.id, a.draft)
            elif a.cmd == "broker-email":
                from .broker_mail import run as broker_mail
                out = broker_mail(conn, a.load_id, a.kind, a.draft)
            elif a.cmd == "report":
                from .reports import to_file
                out = to_file(conn, a.id, a.out)
            elif a.cmd == "read-doc":       # queue it for the local AI (one job at a time)
                row = conn.execute("insert into ai_jobs (kind, priority, payload) values ('read_doc', 1, jsonb_build_object('document_id', %s::bigint)) returning id",
                                   (a.id,)).fetchone()
                conn.commit()
                out = {"queued": row["id"]}
            elif a.cmd == "search-chunks":
                from .chunks import search
                out = {"passages": search(conn, a.query, a.truck or None, a.person or None, source_kind=a.kind or None)}
            elif a.cmd == "doctext":
                from .doctext import run as doctext
                out = doctext(conn, a.id)
            else:
                out = conn.execute("select app.resolve_all() r").fetchone()["r"]
                conn.commit()
    except Exception as e:  # report as JSON so the UI can show it
        out = {"error": f"{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}"}
    print(json.dumps(out, default=str))
    return 0 if "error" not in out else 1


if __name__ == "__main__":
    sys.exit(main())
