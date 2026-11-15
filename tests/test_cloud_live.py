"""Opt-in Postgres recovery test; uses an isolated, disposable schema only."""
import json
import os
from pathlib import Path
import uuid

import pytest

from server import cloud


@pytest.mark.skipif(not os.environ.get("CHESSLEAF_TEST_DATABASE_URL"), reason="No isolated PostgreSQL connection requested")
def test_restart_restores_reader_records_without_derived_cache(tmp_path):
    import psycopg
    from psycopg import sql
    url = os.environ["CHESSLEAF_TEST_DATABASE_URL"]
    schema = "chessleaf_test_" + uuid.uuid4().hex
    with psycopg.connect(url, autocommit=True) as connection:
        connection.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))

    def connect(*_args, **_kwargs):
        return psycopg.connect(url, connect_timeout=20, options="-c search_path=" + schema)

    try:
        warm = object.__new__(cloud.CloudStore)
        warm.root = tmp_path / "first-visit"
        warm.connect = connect
        warm.database_url = url
        warm.initialize()
        book = "a" * 20
        upload = "b" * 32 + ".pdf"
        metadata = {"id": book, "pageCount": 4, "title": "Synthetic recovery book", "source": str(warm.root / "uploads" / upload)}
        records = {f"{book}/book.json": metadata,
                   f"{book}/analysis.json": {"saved": "branch"},
                   f"{book}/lines.json": [{"id": "saved-passage"}],
                   f"{book}/progress.json": {"page": 3},
                   f"{book}/corrections.json": {"saved": "position"},
                   f"{book}/page-0-diagram-ids.json": {"registry": "stable"}}
        for key, value in records.items():
            warm.record(warm.root / key, json.dumps(value).encode())
        warm.record(warm.root / "ai/credentials.enc", b"encrypted-test-ciphertext")
        warm.record(warm.root / book / "page-0-v4.json", b"disposable-cache")

        cold = object.__new__(cloud.CloudStore)
        cold.root = tmp_path / "after-restart"
        cold.connect = connect
        cold.database_url = url
        cold.initialize()
        for key, value in records.items():
            recovered = json.loads((cold.root / key).read_bytes())
            if key.endswith("/book.json"):
                assert recovered["source"] == str(cold.root / "uploads" / upload)
            else:
                assert recovered == value
        assert (cold.root / "ai/credentials.enc").read_bytes() == b"encrypted-test-ciphertext"
        assert not (cold.root / book / "page-0-v4.json").exists()
    finally:
        with psycopg.connect(url, autocommit=True) as connection:
            connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


@pytest.mark.skipif(not os.environ.get("CHESSLEAF_TEST_DATABASE_URL"), reason="No isolated PostgreSQL connection requested")
def test_legacy_import_is_atomic_private_and_recovers_after_restart(tmp_path, monkeypatch):
    import psycopg
    from psycopg import sql
    from cryptography.fernet import Fernet
    url = os.environ["CHESSLEAF_TEST_DATABASE_URL"]
    schema = "chessleaf_test_" + uuid.uuid4().hex
    key = Fernet.generate_key()
    cipher = Fernet(key)
    monkeypatch.setenv("CHESSLEAF_ENCRYPTION_KEY", key.decode())
    with psycopg.connect(url, autocommit=True) as connection:
        connection.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
    def connect(*_args, **_kwargs):
        return psycopg.connect(url, connect_timeout=20, options="-c search_path=" + schema)
    book, filename = "a" * 20, "b" * 32 + ".pdf"
    objects = {"uploads/" + filename: b"original", book + "/assets/corrected.png": b"corrected"}
    class S3:
        fail = True
        def get_paginator(self, _): return self
        def paginate(self, Bucket, Prefix):
            return [{"Contents": [{"Key": key} for key in objects if key.startswith(Prefix)]}]
        def copy_object(self, Bucket, Key, CopySource, ServerSideEncryption):
            if self.fail: raise RuntimeError("Synthetic unavailable storage")
            objects[Key] = objects[CopySource["Key"]]
    try:
        warm = object.__new__(cloud.CloudStore)
        warm.root, warm.database_url, warm.connect, warm.bucket, warm.s3 = tmp_path / "warm", url, connect, "synthetic", S3()
        warm.initialize()
        warm.record(warm.root / book / "book.json", json.dumps({"id": book, "source": "C:\\previous\\uploads\\" + filename}).encode())
        warm.record(warm.root / book / "progress.json", b'{"page":3}')
        warm.record(warm.root / "ai/credentials.enc", b"FERNET\0" + cipher.encrypt(b'{"apiKey":"synthetic-old-key","sessionToken":"old-session"}'))
        warm.record(warm.root / "users/7/ai/credentials.enc", b"FERNET\0" + cipher.encrypt(b'{"sessionToken":"new-session"}'))
        with pytest.raises(RuntimeError): warm.claim_legacy("7")
        assert warm.legacy_available() and not warm.legacy_claimed_by("7")
        with warm.connection() as connection:
            assert connection.execute("SELECT count(*) FROM chessleaf_records WHERE path LIKE 'users/7/%/book.json'").fetchone()[0] == 0
        warm.s3.fail = False
        warm.claim_legacy("7")
        assert not warm.legacy_available() and warm.legacy_claimed_by("7")
        with pytest.raises(ValueError): warm.claim_legacy("8")
        assert objects["users/7/uploads/" + filename] == b"original"
        assert objects["users/7/" + book + "/assets/corrected.png"] == b"corrected"
        cold = object.__new__(cloud.CloudStore)
        cold.root, cold.database_url, cold.connect = tmp_path / "cold", url, connect
        cold.initialize()
        recovered = json.loads((cold.root / "users/7" / book / "book.json").read_bytes())
        assert recovered["source"] == str(cold.root / "users/7/uploads" / filename)
        assert json.loads((cold.root / "users/7" / book / "progress.json").read_bytes()) == {"page": 3}
        credentials = json.loads(cipher.decrypt((cold.root / "users/7/ai/credentials.enc").read_bytes().removeprefix(b"FERNET\0")))
        assert credentials == {"apiKey": "synthetic-old-key", "sessionToken": "new-session"}
        assert (cold.root / book / "book.json").exists()
        assert not (cold.root / "users/8").exists()
    finally:
        with psycopg.connect(url, autocommit=True) as connection:
            connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))
