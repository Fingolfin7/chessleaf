"""Optional hosted persistence: small reader records in Postgres, files in private S3.

The local directory remains a disposable working cache. A single server process
owns it; hosted deployments must use one worker and one instance.
"""
from __future__ import annotations

import os
import json
from pathlib import Path, PureWindowsPath
import re
import threading

_backend = None
_lock = threading.RLock()
_RECORD = re.compile(r"[a-f0-9]{20}/(?:book|analysis|corrections|lines|progress|page-\d+-diagram-ids)\.json$|ai/credentials\.enc$")


class CloudStore:
    def __init__(self, root: Path, database_url: str, bucket: str, region: str):
        import boto3
        import psycopg
        from botocore.config import Config
        self.root = root.resolve()
        self.database_url = database_url
        self.bucket = bucket
        self.connect = psycopg.connect
        self.s3 = boto3.client("s3", region_name=region,
                               config=Config(connect_timeout=10, read_timeout=60, retries={"max_attempts": 3}))

    def connection(self):
        return self.connect(self.database_url, connect_timeout=15)

    def key(self, path: Path) -> str:
        return path.resolve().relative_to(self.root).as_posix()

    def initialize(self):
        with self.connection() as connection:
            connection.execute("CREATE TABLE IF NOT EXISTS chessleaf_records (path text PRIMARY KEY, content bytea NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())")
            for key, content in connection.execute("SELECT path, content FROM chessleaf_records"):
                if not _RECORD.fullmatch(key):
                    continue
                path = self.root / key
                path.parent.mkdir(parents=True, exist_ok=True)
                raw=bytes(content)
                if key.endswith("/book.json"):
                    record=json.loads(raw)
                    # A disposable cache may be replaced on another OS.
                    name=PureWindowsPath(record["source"]).name
                    if not re.fullmatch(r"[a-f0-9]{32}\.(?:pdf|epub|mobi)",name):
                        raise RuntimeError("Hosted book has an invalid source location.")
                    record["source"]=str(self.root/"uploads"/name)
                    raw=json.dumps(record).encode("utf-8")
                path.write_bytes(raw)
                if key == "ai/credentials.enc":
                    path.chmod(0o600)

    def record(self, path: Path, value: bytes):
        key = self.key(path)
        if not _RECORD.fullmatch(key):
            return
        # Complete the durable write before the API acknowledges the change.
        with self.connection() as connection:
            connection.execute("INSERT INTO chessleaf_records(path,content) VALUES (%s,%s) ON CONFLICT(path) DO UPDATE SET content=EXCLUDED.content, updated_at=now()", (key, value))

    def upload(self, path: Path):
        self.s3.upload_file(str(path), self.bucket, self.key(path), ExtraArgs={"ServerSideEncryption": "AES256"})

    def restore(self, path: Path) -> bool:
        from botocore.exceptions import ClientError
        with _lock:
            if path.is_file():
                return True
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_suffix(path.suffix + ".download")
            try:
                self.s3.download_file(self.bucket, self.key(path), str(temporary))
                os.replace(temporary, path)
                return True
            except ClientError as exc:
                if exc.response["Error"]["Code"] in {"404", "NoSuchKey", "NotFound"}:
                    return False
                raise
            finally:
                temporary.unlink(missing_ok=True)


def configure(root: Path):
    global _backend
    if os.environ.get("CHESSLEAF_HOSTED") != "1":
        return
    required = ("DATABASE_URL", "AWS_STORAGE_BUCKET_NAME", "CHESSLEAF_ENCRYPTION_KEY", "CHESSLEAF_PASSWORD")
    if any(not os.environ.get(key) for key in required):
        raise RuntimeError("Hosted Chessleaf requires database, private storage, encryption and login configuration.")
    if len(os.environ["CHESSLEAF_PASSWORD"]) < 20:
        raise RuntimeError("Hosted library password must contain at least 20 characters.")
    from cryptography.fernet import Fernet
    Fernet(os.environ["CHESSLEAF_ENCRYPTION_KEY"].encode())
    backend = CloudStore(root, os.environ["DATABASE_URL"], os.environ["AWS_STORAGE_BUCKET_NAME"], os.environ.get("AWS_S3_REGION_NAME", "eu-north-1"))
    backend.initialize()
    _backend = backend


def persist_record(path: Path, value: bytes):
    if _backend:
        _backend.record(path, value)


def persist_file(path: Path):
    if _backend:
        _backend.upload(path)


def restore_file(path: Path) -> bool:
    return path.is_file() or bool(_backend and _backend.restore(path))


def hosted() -> bool:
    return os.environ.get("CHESSLEAF_HOSTED") == "1"
