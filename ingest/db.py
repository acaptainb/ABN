"""Database access. Every connection acts as a signed-in user so row-level security applies."""
from __future__ import annotations

import os
from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row


@contextmanager
def connect(user_id: int | None = None):
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is not set")
    uid = user_id or int(os.environ.get("ABN_USER_ID") or 0)
    if not uid:
        raise SystemExit("ABN_USER_ID is not set (the user the import runs as)")
    with psycopg.connect(url, row_factory=dict_row, autocommit=False) as conn:
        # session-level setting, committed so a later rollback (preview mode) keeps it
        conn.execute("select set_config('app.user_id', %s, false)", (str(uid),))
        conn.commit()
        yield conn
