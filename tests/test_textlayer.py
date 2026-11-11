"""A book's own text is used exactly; a scan's recognised text is not trusted."""
import io

import chess
import pymupdf
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from server.ai_provider import create_ai_router
from server.line_tree import parse_local_excerpt
from server.linked_passages import create_passage_router
import server.linked_passages as passages
from server.notation import parse_line
import server.selection as selection
from server.textlayer import read_layer, words_in

KINGS = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"


def page_with(lines, image=False):
    document = pymupdf.open()
    page = document.new_page(width=400, height=600)
    if image:
        buffer = io.BytesIO()
        Image.new("RGB", (200, 300), "white").save(buffer, format="PNG")
        page.insert_image(page.rect, stream=buffer.getvalue())
    for i, line in enumerate(lines):
        page.insert_text((40, 60 + i * 30), line)
    return document, page


def sans(result):
    return [move["san"] for move in result["moves"]]


def test_real_text_is_positioned_and_selected_by_rectangle():
    document, page = page_with(["Prose above the moves.", "1.e4 Ke7 2.e5", "Prose below."])
    layer = read_layer(page, 2)
    assert layer["kind"] == "book"
    line = [word for word in layer["words"] if word[4] in ("1.e4", "Ke7", "2.e5")]
    left, top = min(w[0] for w in line), min(w[1] for w in line)
    right, bottom = max(w[2] for w in line), max(w[3] for w in line)
    assert words_in(layer["words"], [[left - 2, top - 2, right - left + 4, bottom - top + 4]]) == "1.e4 Ke7 2.e5"
    # Two rectangles keep the order in which the reader drew them.
    both = words_in(layer["words"], [[0, top + 40, 800, 60], [left - 2, top - 2, right - left + 4, bottom - top + 4]])
    assert both == "Prose below.\n\n1.e4 Ke7 2.e5"
    assert words_in(layer["words"], [[700, 1100, 50, 50]]) == ""
    document.close()


def test_recognised_text_over_a_scan_is_not_treated_as_the_book():
    document, page = page_with(["1.e4 Ke7"], image=True)
    assert read_layer(page, 2)["kind"] == "ocr"
    document.close()
    document, page = page_with(["32 l:tdl!? 'ii'f5 33 b4 deserved some", "34 i.xe5 'it>h7 36 'ii'f3 l:tc7"])
    assert read_layer(page, 2)["kind"] == "ocr"
    document.close()
    document, page = page_with([])
    assert read_layer(page, 2) == {"kind": "none", "words": []}
    document.close()


def test_printed_assessments_and_ellipsis_numbers_are_not_moves():
    assert sans(parse_line("1.e4+- Ke7 2.e5=", KINGS)) == ["e4", "Ke7", "e5"]
    assert sans(parse_line("1.e4 ± Ke7 +– 2.e5", KINGS)) == ["e4", "Ke7", "e5"]
    black = KINGS.replace(" w ", " b ")
    assert sans(parse_line("1…Ke7 2.e4 Kd6", black)) == ["Ke7", "e4", "Kd6"]
    # A dash result still ends the line.
    assert sans(parse_line("1.e4 1–0 Ke7", KINGS)) == ["e4"]
    promotion = "4k3/P7/8/8/8/8/8/4K3 w - - 0 1"
    assert sans(parse_line("1.a8=Q+", promotion)) == ["a8=Q+"]


def test_prose_is_skipped_only_when_that_reads_further():
    mixed = "1.e4 and now Black replies Ke7 after which 2.e5 wins"
    assert sans(parse_line(mixed, KINGS)) == ["e4"]
    assert sans(parse_local_excerpt(mixed, KINGS)) == ["e4", "Ke7", "e5"]
    # A move-shaped word that is not legal still stops the reading.
    stopped = parse_local_excerpt("1.e4 Ke7 then h5 is played 2.e5", KINGS)
    assert sans(stopped) == ["e4", "Ke7"] and stopped["errors"]


@pytest.fixture
def reader(tmp_path):
    book = tmp_path / "book"
    (book / "assets").mkdir(parents=True)
    Image.new("RGB", (400, 400), "white").save(book / "assets/page-0.png")
    layers = {"kind": "book", "words": [[20, 20, 60, 34, "1.e4", 0, 0], [70, 20, 110, 34, "Ke7", 0, 0],
                                        [20, 220, 90, 234, "Because", 1, 0], [100, 220, 140, 234, "1.e4", 1, 0],
                                        [150, 220, 200, 234, "wins.", 1, 0]]}

    def directory(key):
        if key != "test":
            raise HTTPException(404, "Book not found")
        return book

    def page(key, index):
        directory(key)
        return {"width": 400, "height": 400, "boards": [{"id": "p0-b0", "fen": KINGS}]}
    app = FastAPI()
    app.include_router(create_ai_router(tmp_path))
    app.include_router(create_passage_router(tmp_path, directory, page, lambda key, index: layers))
    client = TestClient(app, base_url="http://localhost", client=("127.0.0.1", 8123))
    client.headers["X-Chessleaf-Session"] = client.get("/api/ai/session").json()["sessionToken"]
    return client, layers


def body(rect, **changes):
    return {"diagramId": "p0-b0", "boardPage": 0, "sourcePage": 0, "fen": KINGS, "rects": [rect], "mode": "local", **changes}


def test_book_text_replaces_recognition_and_needs_no_model(reader, monkeypatch):
    client, _ = reader
    monkeypatch.setattr(selection, "_recognize", lambda *args: pytest.fail("Real text must not be recognised from the image"))
    result = client.post("/api/books/test/lines/interpret", json=body([10, 10, 120, 40])).json()
    assert result["textSource"] == "book" and result["transcript"] == "1.e4 Ke7"
    assert sans(result) == ["e4", "Ke7"] and result["source"] == "local"

    client.put("/api/ai/settings", json={"provider": "api", "model": "gpt-6-luna", "apiKey": "test-key"})
    monkeypatch.setattr(passages, "interpret_selection", lambda *args: pytest.fail("Plain notation needs no model"))
    result = client.post("/api/books/test/lines/interpret", json=body([10, 10, 120, 40], mode="model")).json()
    assert result["source"] == "local" and sans(result) == ["e4", "Ke7"]


def test_prose_goes_to_the_model_with_images_only(reader, monkeypatch):
    client, _ = reader
    client.put("/api/ai/settings", json={"provider": "api", "model": "gpt-6-luna", "apiKey": "test-key"})
    received = {}

    def model(data, fen, text, images):
        received.update(text=text, images=images)
        return {"transcript": "Because 1.e4 wins.", "unresolved": [],
                "nodes": [{"id": "a", "parentId": None, "move": "e4", "quote": "e4", "isMainline": True}]}
    monkeypatch.setattr(passages, "interpret_selection", model)
    result = client.post("/api/books/test/lines/interpret", json=body([10, 210, 200, 40], mode="model")).json()
    # The book's words are exact, but only words the reader typed are sent.
    assert received["text"] == "" and len(received["images"]) == 1
    assert result["source"] == "api" and sans(result) == ["e4"]


def test_typed_text_and_scans_keep_their_existing_paths(reader, monkeypatch):
    client, layers = reader
    typed = client.post("/api/books/test/lines/interpret", json=body([10, 10, 120, 40], text="1. e3")).json()
    assert typed["textSource"] == "typed" and sans(typed) == ["e3"]
    layers["kind"] = "ocr"
    monkeypatch.setattr(selection, "_recognize", lambda *args: ("1. e4", False))
    scanned = client.post("/api/books/test/lines/interpret", json=body([10, 10, 120, 40])).json()
    assert scanned["textSource"] == "recognised" and sans(scanned) == ["e4"]
    assert chess.Board(scanned["startFen"]).board_fen() == chess.Board(KINGS).board_fen()
