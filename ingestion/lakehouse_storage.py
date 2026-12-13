"""Medallion S3-compatible storage and DynamoDB/NoSQL session-state adapter."""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from typing import Any

import boto3

from spark_jobs.config import DATA_DIR

LAKE_DIR = Path(os.environ.get("ESD_LAKE_DIR", DATA_DIR / "lake"))
NOSQL_DB_PATH = Path(os.environ.get("ESD_NOSQL_PATH", DATA_DIR / "nosql" / "session_state.db"))


class MedallionLakeStorage:
    """Writes medallion tiers (raw/, staged/, curated/, quarantine/) locally or to AWS S3."""

    def __init__(self, base_dir: Path = LAKE_DIR, s3_bucket: str | None = None) -> None:
        self.base_dir = base_dir
        self.s3_bucket = s3_bucket or os.environ.get("ESD_S3_BUCKET")
        self._s3 = boto3.client("s3") if self.s3_bucket else None
        for tier in ("raw", "staged", "curated", "quarantine"):
            (self.base_dir / tier).mkdir(parents=True, exist_ok=True)

    def write_text(self, tier: str, key: str, content: str) -> str:
        """Persist a medallion artifact locally and optionally mirror to S3."""
        local_path = self.base_dir / tier / key
        local_path.parent.mkdir(parents=True, exist_ok=True)
        local_path.write_text(content, encoding="utf-8")

        if self._s3 and self.s3_bucket:
            s3_key = f"{tier}/{key}"
            self._s3.put_object(
                Bucket=self.s3_bucket,
                Key=s3_key,
                Body=content.encode("utf-8"),
                ServerSideEncryption="AES256",
            )
            return f"s3://{self.s3_bucket}/{s3_key}"
        return str(local_path)

    def tier_path(self, tier: str, subpath: str = "") -> Path:
        return self.base_dir / tier / subpath if subpath else self.base_dir / tier


class SessionStateNoSQLStore:
    """DynamoDB-compatible NoSQL document store for session state & user activity profiles.

    Uses AWS DynamoDB via boto3 when ESD_DYNAMODB_TABLE is set, otherwise uses a local
    SQLite document store mirroring the exact (user_session, event_date) PK/SK + user_id GSI.
    """

    def __init__(
        self,
        local_db_path: Path = NOSQL_DB_PATH,
        dynamodb_table: str | None = None,
    ) -> None:
        self.local_db_path = local_db_path
        self.dynamodb_table = dynamodb_table or os.environ.get("ESD_DYNAMODB_TABLE")
        self._ddb_table = (
            boto3.resource("dynamodb").Table(self.dynamodb_table) if self.dynamodb_table else None
        )
        self.local_db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_local_schema()

    def _init_local_schema(self) -> None:
        con = sqlite3.connect(str(self.local_db_path))
        try:
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS session_state (
                    user_session TEXT NOT NULL,
                    event_date TEXT NOT NULL,
                    user_id INTEGER NOT NULL,
                    last_event_ts TEXT NOT NULL,
                    document_json TEXT NOT NULL,
                    PRIMARY KEY (user_session, event_date)
                )
                """
            )
            con.execute(
                "CREATE INDEX IF NOT EXISTS idx_session_user_ts ON session_state (user_id, last_event_ts DESC)"
            )
            con.commit()
        finally:
            con.close()

    def put_batch(self, items: list[dict[str, Any]]) -> int:
        """Upsert semi-structured NoSQL session documents."""
        if not items:
            return 0
        con = sqlite3.connect(str(self.local_db_path))
        try:
            con.executemany(
                """
                INSERT INTO session_state (user_session, event_date, user_id, last_event_ts, document_json)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_session, event_date) DO UPDATE SET
                    last_event_ts = excluded.last_event_ts,
                    document_json = excluded.document_json
                """,
                [
                    (
                        str(it["user_session"]),
                        str(it["event_date"]),
                        int(it["user_id"]),
                        str(it["last_event_ts"]),
                        json.dumps(it),
                    )
                    for it in items
                ],
            )
            con.commit()
        finally:
            con.close()

        if self._ddb_table is not None:
            with self._ddb_table.batch_writer() as batch:
                for it in items:
                    batch.put_item(Item=it)
        return len(items)

    def get_session(self, user_session: str, event_date: str) -> dict[str, Any] | None:
        con = sqlite3.connect(str(self.local_db_path))
        try:
            row = con.execute(
                "SELECT document_json FROM session_state WHERE user_session = ? AND event_date = ?",
                (user_session, event_date),
            ).fetchone()
            return json.loads(row[0]) if row else None
        finally:
            con.close()

    def query_by_user(self, user_id: int, limit: int = 20) -> list[dict[str, Any]]:
        con = sqlite3.connect(str(self.local_db_path))
        try:
            rows = con.execute(
                """
                SELECT document_json FROM session_state
                WHERE user_id = ?
                ORDER BY last_event_ts DESC
                LIMIT ?
                """,
                (user_id, limit),
            ).fetchall()
            return [json.loads(r[0]) for r in rows]
        finally:
            con.close()

    def count_items(self) -> int:
        con = sqlite3.connect(str(self.local_db_path))
        try:
            row = con.execute("SELECT COUNT(*) FROM session_state").fetchone()
            return int(row[0]) if row else 0
        finally:
            con.close()
