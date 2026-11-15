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
import hmac
import secrets

_backend = None
_lock = threading.RLock()
_LEGACY_RECORD = r"(?:[a-f0-9]{20}/(?:book|analysis|corrections|lines|progress|page-\d+-diagram-ids)\.json|ai/credentials\.enc)"
_RECORD = re.compile(r"(?:users/[1-9][0-9]{0,18}/)?" + _LEGACY_RECORD)


def user_prefix(user_id: str) -> str:
    if not re.fullmatch(r"[1-9][0-9]{0,18}", user_id):
        raise ValueError("Invalid account identity.")
    return f"users/{user_id}/"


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
            connection.execute("CREATE TABLE IF NOT EXISTS chessleaf_legacy_claim (id integer PRIMARY KEY CHECK (id=1), user_id text)")
            connection.execute("INSERT INTO chessleaf_legacy_claim(id,user_id) VALUES (1,NULL) ON CONFLICT DO NOTHING")
            for key, content in connection.execute("SELECT path, content FROM chessleaf_records"):
                self.restore_record(key, content)

    def restore_record(self, key: str, content: bytes):
        if not _RECORD.fullmatch(key):
            return
        path = self.root / key
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = bytes(content)
        if key.endswith("/book.json"):
            record = json.loads(raw)
            name = PureWindowsPath(record["source"]).name
            if not re.fullmatch(r"[a-f0-9]{32}\.(?:pdf|epub|mobi)", name):
                raise RuntimeError("Hosted book has an invalid source location.")
            record["source"] = str(path.parent.parent / "uploads" / name)
            raw = json.dumps(record).encode("utf-8")
        path.write_bytes(raw)
        if key.endswith("ai/credentials.enc"):
            path.chmod(0o600)

    def legacy_available(self):
        with self.connection() as connection:
            return bool(connection.execute("SELECT user_id IS NULL AND EXISTS(SELECT 1 FROM chessleaf_records WHERE path ~ '^[a-f0-9]{20}/book[.]json$') FROM chessleaf_legacy_claim WHERE id=1").fetchone()[0])

    def legacy_claimed_by(self, user_id: str):
        with self.connection() as connection:
            return connection.execute("SELECT user_id FROM chessleaf_legacy_claim WHERE id=1").fetchone()[0] == user_id

    def claim_legacy(self, user_id: str):
        prefix = user_prefix(user_id)
        imported = []
        with self.connection() as connection:
            owner = connection.execute("SELECT user_id FROM chessleaf_legacy_claim WHERE id=1 FOR UPDATE").fetchone()[0]
            if owner is not None:
                raise ValueError("The previous library has already been imported.")
            legacy = [(key, bytes(content)) for key, content in connection.execute("SELECT path,content FROM chessleaf_records WHERE path NOT LIKE 'users/%'") if re.fullmatch(_LEGACY_RECORD, key)]
            if not any(key.endswith("/book.json") for key, _ in legacy):
                raise ValueError("There is no previous library to import.")
            existing = dict(connection.execute("SELECT path,content FROM chessleaf_records WHERE path LIKE %s", (prefix + "%",)))
            if any(prefix + key in existing and key != "ai/credentials.enc" for key, _ in legacy):
                raise ValueError("This account already has one of these books. Import into an account without that book to preserve both sets of saved work.")
            objects = set()
            for key, content in legacy:
                if key.endswith("/book.json"):
                    name = PureWindowsPath(json.loads(content)["source"]).name
                    if not re.fullmatch(r"[a-f0-9]{32}\.(?:pdf|epub|mobi)", name):
                        raise RuntimeError("The previous book has an invalid source location.")
                    objects.add("uploads/" + name)
                    for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=key.split("/")[0] + "/assets/"):
                        objects.update(item["Key"] for item in page.get("Contents", []))
            # Copy before committing metadata; failed imports leave the original intact.
            for key in sorted(objects):
                self.s3.copy_object(Bucket=self.bucket, Key=prefix + key, CopySource={"Bucket": self.bucket, "Key": key}, ServerSideEncryption="AES256")
            for key, content in legacy:
                if key == "ai/credentials.enc":
                    from cryptography.fernet import Fernet
                    cipher = Fernet(os.environ["CHESSLEAF_ENCRYPTION_KEY"].encode())
                    old = json.loads(cipher.decrypt(content.removeprefix(b"FERNET\0")))
                    current = existing.get(prefix + key)
                    current = json.loads(cipher.decrypt(bytes(current).removeprefix(b"FERNET\0"))) if current else {}
                    if current.get("apiKey") or current.get("codex"):
                        raise ValueError("Import your previous library before adding new model connections to this account.")
                    old["sessionToken"] = current.get("sessionToken") or secrets.token_urlsafe(32)
                    content = b"FERNET\0" + cipher.encrypt(json.dumps(old).encode())
                destination = prefix + key
                connection.execute("INSERT INTO chessleaf_records(path,content) VALUES (%s,%s) ON CONFLICT(path) DO UPDATE SET content=EXCLUDED.content,updated_at=now()", (destination, content))
                imported.append((destination, content))
            connection.execute("UPDATE chessleaf_legacy_claim SET user_id=%s WHERE id=1", (user_id,))
        for key, content in imported:
            self.restore_record(key, content)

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
    required = ("DATABASE_URL", "AWS_STORAGE_BUCKET_NAME", "CHESSLEAF_ENCRYPTION_KEY")
    if os.environ.get("CHESSLEAF_ACCOUNTS") != "1":
        required += ("CHESSLEAF_PASSWORD",)
    if any(not os.environ.get(key) for key in required):
        raise RuntimeError("Hosted Chessleaf requires database, private storage, encryption and login configuration.")
    if os.environ.get("CHESSLEAF_ACCOUNTS") != "1" and len(os.environ["CHESSLEAF_PASSWORD"]) < 20:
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


def legacy_available() -> bool:
    return bool(_backend and _backend.legacy_available())


def legacy_claimed_by(user_id: str) -> bool:
    return bool(_backend and _backend.legacy_claimed_by(user_id))


def claim_legacy(user_id: str, password: str):
    expected = os.environ.get("CHESSLEAF_PASSWORD", "")
    if not expected or len(password) > 256 or not hmac.compare_digest(hashlib_digest(password), hashlib_digest(expected)):
        raise ValueError("That previous library password did not match.")
    if not _backend:
        raise RuntimeError("Previous library storage is unavailable. Please try again later.")
    _backend.claim_legacy(user_id)


def hashlib_digest(value: str):
    import hashlib
    return hashlib.sha256(value.encode()).digest()
