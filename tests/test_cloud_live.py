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
