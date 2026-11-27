from __future__ import annotations

import json
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path

from .models import CommandRequest, CommandResult


class JournalFull(Exception):
    pass


@dataclass
class PreviousRequest:
    conflict: bool
    http_status: int | None
    response: dict | None


class RequestJournal:
    """Durable at-most-once reservations within a bounded retention window.

    A pending row is written BEFORE any network action. If the process crashes
    after Tuya receives a command, the pending row is never automatically retried.
    Rows expire after seven days by default. Preserve the database between runs;
    use exactly one application worker/replica to preserve command ordering.
    """

    def __init__(self, path: str, ttl_seconds: int, max_entries: int):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.execute("PRAGMA busy_timeout=1000")
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS requests (
                request_id TEXT PRIMARY KEY,
                fingerprint TEXT NOT NULL,
                created_at REAL NOT NULL,
                http_status INTEGER,
                response TEXT
            )
        """)
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries

    def close(self) -> None:
        self.db.close()

    def claim(self, request: CommandRequest) -> PreviousRequest | None:
        key = str(request.request_id)
        fingerprint = json.dumps([request.action, request.position, request.expected_mode], separators=(",", ":"))
        self.db.execute("BEGIN IMMEDIATE")
        try:
            self.db.execute("DELETE FROM requests WHERE created_at < ?", (time.time() - self.ttl_seconds,))
            row = self.db.execute(
                "SELECT fingerprint, http_status, response FROM requests WHERE request_id = ?", (key,)
            ).fetchone()
            if row:
                result = PreviousRequest(
                    conflict=row[0] != fingerprint,
                    http_status=row[1], response=json.loads(row[2]) if row[2] else None,
                )
                self.db.execute("COMMIT")
                return result
            count = self.db.execute("SELECT COUNT(*) FROM requests").fetchone()[0]
            if count >= self.max_entries:
                # Never evict an unexpired receipt just to accept another action.
                raise JournalFull()
            self.db.execute(
                "INSERT INTO requests (request_id, fingerprint, created_at) VALUES (?, ?, ?)",
                (key, fingerprint, time.time()),
            )
            self.db.execute("COMMIT")
            return None
        except BaseException:
            self.db.execute("ROLLBACK")
            raise

    def finish(self, response: CommandResult, http_status: int) -> None:
        self.db.execute(
            "UPDATE requests SET http_status = ?, response = ? WHERE request_id = ?",
            (http_status, response.model_dump_json(), str(response.request_id)),
        )
