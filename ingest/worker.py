"""ABN background worker — one always-on process next to the web app.

  python -m ingest worker

Jobs (each isolated: a failure is logged and retried next round, never stops the others):
  every 30 s   on-time engine (GPS arrivals/departures, ETAs, late risk, detention, silent GPS)
  every 60 s   notifications from the state of the data (expiring, missing POD, maintenance, AI inbox…)
  every 60 s   look up locations of new stops (only when ABN_GEOCODER=census)
  within seconds of a new email (IMAP IDLE), else every 2 min: read the mailboxes set in Admin → Email
  every 10 min extract text from new documents
  hourly       miles by state from GPS, for IFTA
  every 6 h    fraud and leak rules for this month and the last one (also runs with the button on the Alerts page)
  every 5 min  scheduled reports whose time has come (ingest/reports.py)
  every 60 s   email notifications to people who turned that on (never from a DEMO database)
  every 60 s   group chat from Telegram: driver, truck and load of new messages, papers among the photos, conversations to the AI queue
  daily        clear old notifications
  always       Telegram bot (only when TELEGRAM_BOT_TOKEN is set)
  every 60 s   heartbeat (worker_heartbeats), so the app can show when this process has stopped
  every 15 s   Samsara (trucks, GPS, faults, inspections, maintenance) when an account is on
  DEMO only    simulated truck movement (database must be abn_demo and marked demo)
"""
from __future__ import annotations

import os
import sys
import threading
import time
import traceback
from datetime import datetime, timedelta

import psycopg
from psycopg.rows import dict_row

from .common import CENTRAL
from .db import connect


def log(msg: str) -> None:
    print(f"{datetime.now():%Y-%m-%d %H:%M:%S} [worker] {msg}", file=sys.stderr, flush=True)


def plain():
    return psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row, autocommit=True)


def automation_users() -> list[int]:
    with plain() as c:
        return [r["user_id"] for r in c.execute("select user_id from app.automation_users()").fetchall()]


def job_ontime() -> dict:
    with plain() as c:
        r = c.execute("select app.run_ontime() r").fetchone()["r"]
        return {**r, "not_moving": c.execute("select app.run_not_moving() n").fetchone()["n"]}


def job_notifications() -> dict:
    with plain() as c:
        r = c.execute("select app.make_notifications() r").fetchone()["r"]
        return {**r, "factoring": c.execute("select app.run_factoring() n").fetchone()["n"],
                "announcements": c.execute("select app.run_announcements() n").fetchone()["n"],
                "safety": c.execute("select app.run_safety() n").fetchone()["n"],
                "alert_reminders": c.execute("select app.run_alert_reminders() n").fetchone()["n"]}


def job_prune() -> dict:
    with plain() as c:
        return {"pruned": c.execute("select app.prune_notifications() n").fetchone()["n"]}


def worker_conn(uid: int):
    """Connection acting as a user, marked as the worker (only the worker may read mailbox passwords)."""
    cm = connect(uid)
    conn = cm.__enter__()
    try:
        conn.execute("select set_config('app.worker', '1', false)")
        conn.commit()
    except Exception:
        cm.__exit__(*sys.exc_info())
        raise
    return cm, conn


def heartbeat(worker: str, status: str = "ok", **detail) -> None:
    """Lets the app show that the worker is alive (worker_heartbeats). Never stops the worker itself."""
    import json
    try:
        with plain() as c:
            c.execute("select set_config('app.worker', '1', false)")
            c.execute("select app.heartbeat(%s, %s, %s::jsonb)", (worker, status, json.dumps(detail)))
    except Exception as e:  # noqa: BLE001
        log(f"heartbeat failed: {type(e).__name__}: {e}")


def per_org(fn):
    def run() -> dict:
        out, errors = {}, []
        for uid in automation_users():
            cm, conn = worker_conn(uid)
            try:
                r = fn(conn)
                if r:
                    out[uid] = r
            except Exception as e:  # noqa: BLE001 — the other companies still get their turn
                conn.rollback()
                errors.append(e)
            finally:
                cm.__exit__(None, None, None)
        if errors:
            raise errors[0]
        return out
    return run


def ai_job_once() -> dict | None:
    """Run the next queued AI job (one at a time — one GPU, one model). None when there's nothing to do."""
    with plain() as c:
        j = c.execute("select * from app.next_ai_job()").fetchone()
        if not j or j["id"] is None:
            return None
        uid = j["created_by"]
        if uid is not None:
            ok_user = c.execute(
                # not from the users table: this connection has no user yet, so row security shows none
                "select 1 from app.session_user_info(%s) where active and org_active and (is_owner or perms && array['dispatch.edit','finance.edit','imports.create'])",
                (uid,),
            ).fetchone()
            if not ok_user:
                uid = None
        if uid is None:
            auto = c.execute("select user_id from app.automation_users() where org_id = %s", (j["org_id"],)).fetchone()
            uid = auto["user_id"] if auto else None
    if uid is None:
        err = "No active owner or admin user available to run this AI job"
        with plain() as c:
            c.execute("select app.finish_ai_job(%s, false, null, %s)", (j["id"], err))
        return {"error": err}
    ok, result, error = False, None, None
    cm, conn = worker_conn(uid)
    try:
        if j["kind"] == "read_email":
            from .mail import read_email
            result = read_email(conn, int(j["payload"]["email_id"]))
        elif j["kind"] == "read_doc":
            from .mail import read_document
            result = read_document(conn, int(j["payload"]["document_id"]))
        elif j["kind"] == "read_telegram":
            from .telegram_brain import read
            result = read(conn, [int(i) for i in j["payload"]["ids"]])
        else:
            result = {"error": f"unknown job {j['kind']}"}
        ok = "error" not in (result or {})
        error = (result or {}).get("error")
    except Exception as e:  # noqa: BLE001
        conn.rollback()
        error = f"{type(e).__name__}: {e}"
    finally:
        cm.__exit__(None, None, None)
    import json
    with plain() as c:
        c.execute("select app.finish_ai_job(%s, %s, %s::jsonb, %s)", (j["id"], ok, json.dumps(result, default=str) if result else None, error))
    log(f"ai job {j['id']} {j['kind']}: {'done' if ok else 'failed: ' + str(error)}")
    return result or {}


def ai_queue_loop() -> None:
    beat = 0.0
    while True:
        if time.monotonic() >= beat:
            heartbeat("ai-queue")
            beat = time.monotonic() + 60
        try:
            if ai_job_once() is None:
                time.sleep(3)
        except Exception as e:  # noqa: BLE001
            log(f"ai queue failed: {type(e).__name__}: {e}")
            time.sleep(10)


def drain_ai_queue() -> dict:
    """Run every queued AI job now (command line / tests)."""
    n = 0
    while ai_job_once() is not None:
        n += 1
    return {"jobs": n}


def job_email(conn) -> dict:
    from .mail import run
    return run(conn, None, 3)


def job_doctext(conn) -> dict:
    from .doctext import run
    return run(conn, None)


def job_chunks(conn) -> dict:
    from .chunks import run
    return run(conn)


def job_geocode(conn) -> dict:
    from .geocode import run
    return run(conn)


def job_insights(conn) -> dict:
    from .insights import run
    return run(conn)


def job_reports(conn) -> dict:
    from .reports import run
    return run(conn)


def job_proposals(conn) -> dict:
    from .proposals import run
    return run(conn)


def job_telegram_chat(conn) -> dict:
    from .telegram_brain import job
    return job(conn)


def job_alert_mail(conn) -> dict:
    from .alert_mail import queue, run
    return {**queue(conn), **run(conn)}


def job_rules(conn) -> dict:
    from .rules import run_rules
    first = datetime.now(CENTRAL).date().replace(day=1)
    got = [run_rules(conn, f"{d:%Y-%m}") for d in (first - timedelta(days=1), first)]
    return {"new_alerts": sum(r["created"] for r in got), "closed": sum(r["closed"] for r in got)}


def job_state_miles(conn) -> dict:
    from .state_miles import run
    return run(conn)


def job_samsara(conn) -> dict:
    from .samsara import run
    return run(conn)


def mailboxes() -> list[dict]:
    """Every company's active mailboxes with their passwords, for the IDLE watcher. Kept in memory only."""
    out = []
    for uid in automation_users():
        cm, conn = worker_conn(uid)
        try:
            out += [b for b in conn.execute("select id, address, imap_host, app.mailbox_secret(id) password from mailboxes where active").fetchall() if b["password"]]
        finally:
            cm.__exit__(None, None, None)
    return out


def is_demo() -> bool:
    with plain() as c:
        return bool(c.execute("select app.is_demo() d").fetchone()["d"])


def main() -> int:
    jobs: list[tuple[str, float, object]] = [("ontime", 30, job_ontime), ("notifications", 60, job_notifications), ("prune", 86400, job_prune),
                                             ("doctext", 600, per_org(job_doctext)), ("chunks", 60, per_org(job_chunks)), ("insights", 1800, per_org(job_insights)),
                                             ("reports", 300, per_org(job_reports)), ("rules", 6 * 3600, per_org(job_rules)),
                                             ("proposals", 300, per_org(job_proposals)), ("state-miles", 3600, per_org(job_state_miles)),
                                             ("telegram-chat", 60, per_org(job_telegram_chat))]
    jobs.append(("email", 120, per_org(job_email)))      # every company's mailboxes (Admin → Email); nothing to do until one is added
    jobs.append(("samsara", 15, per_org(job_samsara)))   # nothing to do until a token is saved
    if os.environ.get("ABN_GEOCODER") == "census":
        jobs.append(("geocode", 60, per_org(job_geocode)))
    if is_demo():
        from .demo_gps import step
        jobs.insert(0, ("demo-gps", 30, step))
        log("DEMO database: simulated GPS is on (positions are fake and labeled DEMO in the app)")
    else:
        jobs.append(("alert-mail", 60, per_org(job_alert_mail)))
    from .mailwatch import Watcher
    watcher = Watcher(mailboxes, log)
    jobs.append(("mail-watch", 300, lambda: watcher.start_missing() and None))
    threading.Thread(target=ai_queue_loop, name="ai-queue", daemon=True).start()
    if os.environ.get("TELEGRAM_BOT_TOKEN"):
        from .telegram_bot import run_forever
        threading.Thread(target=run_forever, args=(heartbeat,), name="telegram", daemon=True).start()
    log("started: ai queue (one job at a time, chat first), " + ", ".join(f"{n} every {int(s)}s" for n, s, _ in jobs))
    next_run = {n: time.monotonic() + (5 if n in ("ontime", "demo-gps", "notifications", "samsara") else 20) for n, _, _ in jobs}
    failed: dict[str, str] = {}      # jobs whose last run failed
    beat = 0.0
    while True:
        now = time.monotonic()
        if now >= beat:
            heartbeat("worker", "error" if failed else "ok", pid=os.getpid(), failing=failed)
            beat = now + 60
        if watcher.bell.is_set():           # new mail: read it now
            watcher.bell.clear()
            next_run["email"] = now
        for name, every, fn in jobs:
            if now < next_run[name]:
                continue
            next_run[name] = now + (600 if name == "email" and watcher.all_listening() else every)
            t0 = time.monotonic()
            try:
                out = fn()
                failed.pop(name, None)
                quiet = {"etas", "positions", "odometers"}          # happen every round: not worth a log line
                busy = any(v for k, v in out.items() if k not in quiet and isinstance(v, (int, float)) and v) if isinstance(out, dict) else bool(out)
                if busy or os.environ.get("ABN_WORKER_VERBOSE"):
                    log(f"{name}: {out} ({time.monotonic() - t0:.2f}s)")
            except Exception as e:  # noqa: BLE001 — keep the worker alive
                log(f"{name} failed: {type(e).__name__}: {e}")
                failed[name] = type(e).__name__
                if os.environ.get("ABN_WORKER_VERBOSE"):
                    traceback.print_exc()
        time.sleep(1)
