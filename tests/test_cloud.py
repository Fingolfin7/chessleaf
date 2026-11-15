"""Persistence boundaries: durable records versus disposable recognition cache."""
import json
from pathlib import Path

import pytest

from server import cloud, store


def test_restores_windows_book_paths_into_a_new_cache(tmp_path):
    backend = object.__new__(cloud.CloudStore)
    backend.root = tmp_path
    key = "a" * 20 + "/book.json"
    filename = "b" * 32 + ".pdf"
    raw = json.dumps({"source": "C:\\ephemeral\\uploads\\" + filename}).encode()

    class Connection:
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def execute(self, query):
            return [(key, raw)] if query.startswith("SELECT") else []

    backend.connection = Connection
    backend.initialize()
    restored = json.loads((tmp_path / key).read_bytes())
    assert restored["source"] == str(tmp_path / "uploads" / filename)


def test_account_records_restore_inside_their_owners_directory(tmp_path):
    backend = object.__new__(cloud.CloudStore)
    backend.root = tmp_path
    book = "a" * 20
    filename = "b" * 32 + ".pdf"
    for owner in ("1", "2"):
        key = f"users/{owner}/{book}/book.json"
        backend.restore_record(key, json.dumps({"source": "C:\\old\\uploads\\" + filename}).encode())
        restored = json.loads((tmp_path / key).read_bytes())
        assert restored["source"] == str(tmp_path / "users" / owner / "uploads" / filename)
    for value in ("../1", "0", "1/../../2", "not-an-account"):
        with pytest.raises(ValueError):
            cloud.user_prefix(value)


def test_only_authoritative_records_are_saved(tmp_path):
    backend = object.__new__(cloud.CloudStore)
    backend.root = tmp_path
    saved = []

    class Connection:
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def execute(self, query, values): saved.append(values)

    backend.connection = Connection
    book = tmp_path / ("a" * 20)
    for name in ("book.json", "analysis.json", "lines.json", "corrections.json", "progress.json", "page-3-diagram-ids.json"):
        backend.record(book / name, b"saved")
    backend.record(tmp_path / "ai/credentials.enc", b"ciphertext")
    for name in ("page-3-v4.json", "page-3-text.json", "glyphs.json", "sprites.json"):
        backend.record(book / name, b"cache")
    assert len(saved) == 7
    with pytest.raises(ValueError):
        backend.key(tmp_path.parent / "outside")


def test_failed_durable_save_is_not_acknowledged_or_mirrored(tmp_path, monkeypatch):
    path = tmp_path / "analysis.json"
    path.write_text('{"kept":true}')

    def unavailable(*_): raise RuntimeError("database unavailable")
    monkeypatch.setattr(store, "persist_record", unavailable)
    with pytest.raises(RuntimeError):
        store.write_json(path, {"new": True})
    assert store.read_json(path, {}) == {"kept": True}
    assert not list(tmp_path.glob("*.tmp"))


def test_s3_restore_is_atomic_and_uses_only_private_bucket(tmp_path):
    backend = object.__new__(cloud.CloudStore)
    backend.root = tmp_path
    backend.bucket = "chessleaf-test-only"
    calls = []

    class S3:
        def download_file(self, bucket, key, destination):
            calls.append((bucket, key))
            Path(destination).write_bytes(b"original-book")
        def upload_file(self, source, bucket, key, ExtraArgs):
            calls.append((bucket, key, ExtraArgs))

    backend.s3 = S3()
    source = tmp_path / "uploads/book.pdf"
    assert backend.restore(source)
    assert source.read_bytes() == b"original-book"
    assert backend.restore(source)  # The warm cache does not redownload.
    backend.upload(source)
    assert calls == [("chessleaf-test-only", "uploads/book.pdf"), ("chessleaf-test-only", "uploads/book.pdf", {"ServerSideEncryption": "AES256"})]
    assert not list(source.parent.glob("*.download"))
