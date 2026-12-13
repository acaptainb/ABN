"""Know about new email within seconds (IMAP IDLE) instead of checking every two minutes.

One thread per mailbox keeps a connection open and only rings a bell; the normal email job does the reading, so a message is
never handled twice. Servers drop a quiet connection after about 30 minutes, so it's renewed every 25. If IDLE doesn't work,
the two-minute check simply continues.
"""
from __future__ import annotations

import imaplib
import threading
import time

RENEW = 25 * 60


def wait_for_mail(imap, seconds: float) -> bool:
    """IDLE until the server reports a new message (True) or the time is up (False). The connection can't be reused afterwards."""
    tag = imap._new_tag()                       # Python 3.13's imaplib has no IDLE of its own
    imap.send(tag + b" IDLE\r\n")
    if not imap.readline().startswith(b"+"):
        raise RuntimeError("the mail server doesn't support IDLE")
    end = time.monotonic() + seconds
    while (left := end - time.monotonic()) > 0:
        imap.sock.settimeout(left)
        try:
            line = imap.readline()
        except TimeoutError:
            return False
        if not line:
            raise ConnectionError("the mail server closed the connection")
        if line.startswith(b"*") and line.strip().upper().endswith(b" EXISTS"):
            return True
        if line.upper().startswith(b"* BYE"):
            raise ConnectionError("the mail server said goodbye")
    return False


class Watcher:
    """boxes() → [{id, address, imap_host, password}] for every active mailbox of every company."""

    def __init__(self, boxes, log, connect=lambda host: imaplib.IMAP4_SSL(host, timeout=60), renew: float = RENEW):
        self.boxes, self.log, self.connect, self.renew = boxes, log, connect, renew
        self.bell = threading.Event()
        self.listening: set[int] = set()
        self.threads: dict[int, threading.Thread] = {}

    def start_missing(self) -> int:
        """Called every few minutes: new mailboxes get a thread. A thread ends by itself when its mailbox is removed."""
        ids = [b["id"] for b in self.boxes()]
        for i in ids:
            if i not in self.threads or not self.threads[i].is_alive():
                self.threads[i] = threading.Thread(target=self._run, args=(i,), name=f"mail-{i}", daemon=True)
                self.threads[i].start()
        return len(ids)

    def all_listening(self) -> bool:
        alive = {i for i, t in self.threads.items() if t.is_alive()}
        return bool(alive) and alive <= self.listening

    def once(self, box: dict) -> bool:
        imap = self.connect(box["imap_host"])
        try:
            imap.login(box["address"], box["password"])
            imap.select("INBOX", readonly=True)
            self.listening.add(box["id"])
            self.bell.set()                      # anything that came while we were disconnected
            return wait_for_mail(imap, self.renew)
        finally:
            self.listening.discard(box["id"])
            imap.shutdown()

    def _run(self, box_id: int) -> None:
        wait = 30.0
        while True:
            began = time.monotonic()
            try:
                box = next((b for b in self.boxes() if b["id"] == box_id), None)      # fresh each time: password or status may have changed
                if not box:
                    return
                if self.once(box):
                    self.bell.set()
                wait = 30.0
            except Exception as e:  # noqa: BLE001
                self.log(f"mailbox {box_id}: not listening ({type(e).__name__}); trying again in {wait:.0f}s")
                time.sleep(wait)
                wait = 30.0 if time.monotonic() - began > 600 else min(wait * 2, 1800)
