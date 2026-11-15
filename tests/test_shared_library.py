"""Two signed-in devices share durable books and reading progress."""
import os
import tempfile

os.environ.setdefault("CHESSLEAF_DATA_DIR", tempfile.mkdtemp(prefix="chessleaf-test-"))

import pymupdf
from fastapi.testclient import TestClient

from server import app as reader, cloud, hosting


def test_phone_reopens_laptop_book_after_original_cache_is_lost(tmp_path, monkeypatch):
    monkeypatch.setenv("CHESSLEAF_HOSTED", "1")
    monkeypatch.setenv("CHESSLEAF_PASSWORD", "synthetic-shared-library-password")
    monkeypatch.setenv("CHESSLEAF_ART_SCAN", "0")
    monkeypatch.setattr(reader, "DATA", tmp_path)
    monkeypatch.setattr(hosting, "_attempts", {})
    objects, records = {}, {}

    class Storage:
        def record(self, path, content):
            records[path.relative_to(tmp_path).as_posix()] = content

        def upload(self, path):
            objects[path.relative_to(tmp_path).as_posix()] = path.read_bytes()

        def restore(self, path):
            content = objects.get(path.relative_to(tmp_path).as_posix())
            if content is None:
                return False
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
            return True

    monkeypatch.setattr(cloud, "_backend", Storage())
    laptop = TestClient(reader.app, base_url="https://chessleaf.example")
    phone = TestClient(reader.app, base_url="https://chessleaf.example")
    assert phone.get("/api/books").status_code == 401
    for device in (laptop, phone):
        assert device.post("/login", data={"password": os.environ["CHESSLEAF_PASSWORD"]}, follow_redirects=False).status_code == 303

    with pymupdf.open() as document:
        for title in ("First page", "Second page"):
            document.new_page().insert_text((40, 40), title)
        uploaded = laptop.post("/api/books", files={"file": ("Device handoff.pdf", document.tobytes(), "application/pdf")})
    assert uploaded.status_code == 200
    book = uploaded.json()["id"]
    assert len(objects) == 1
    assert laptop.put(f"/api/books/{book}/progress", json={"page": 1}).status_code == 200
    assert laptop.put(f"/api/books/{book}/progress", json={"page": 2}).status_code == 400

    # Losing the working copy must not hide the book or lose its reading place.
    original = next((tmp_path / "uploads").iterdir())
    original.unlink()
    listed = phone.get("/api/books").json()["books"]
    assert listed[0]["id"] == book and listed[0]["initialPage"] == 1
    assert "source" not in listed[0]
    assert phone.get(f"/api/books/{book}").json()["initialPage"] == 1
    page = phone.get(f"/api/books/{book}/pages/1")
    assert page.status_code == 200 and original.is_file()
    assert phone.get(page.json()["imageUrl"]).status_code == 200
    assert f"{book}/progress.json" in records

    phone.post("/logout", follow_redirects=False)
    assert phone.get(page.json()["imageUrl"]).status_code == 401
    assert laptop.get(f"/api/books/{book}").status_code == 200
