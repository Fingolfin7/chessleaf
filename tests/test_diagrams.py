"""Corrections, saved analysis, book artwork and the library, on generated pages."""
import io
import os
import tempfile

os.environ.setdefault("CHESSLEAF_DATA_DIR", tempfile.mkdtemp(prefix="chessleaf-test-"))

import chess
import cv2
import numpy as np
import pymupdf
import pytest
from fastapi.testclient import TestClient
from PIL import Image

import server.app as reader
from server.diagram_ids import identify_diagrams
from server.recognition import (facing, find_boards, grid_quality, pattern_candidates, position_fen, stretched_boards,
                                refine_grid, uncertain_squares)

client = TestClient(reader.app)
EMPTY = ["11111111"] * 8


def board_image(square=40, border=True, light=255, dark=150):
    image = np.full((square * 8 + 80, square * 8 + 80), 255, np.uint8)
    for r in range(8):
        for c in range(8):
            image[40 + r * square:40 + (r + 1) * square, 40 + c * square:40 + (c + 1) * square] = light if (r + c) % 2 == 0 else dark
    if border:
        cv2.rectangle(image, (39, 39), (40 + square * 8, 40 + square * 8), 0, 2)
    return image


def rows(**squares):
    """Rows as printed, from square names such as e1="K"."""
    grid = [["1"] * 8 for _ in range(8)]
    for name, piece in squares.items():
        grid[8 - int(name[1])]["abcdefgh".index(name[0])] = piece
    return ["".join(row) for row in grid]


@pytest.fixture
def book(monkeypatch, request):
    monkeypatch.setenv("CHESSLEAF_ART_SCAN", "0")
    buffer = io.BytesIO()
    Image.fromarray(board_image()).save(buffer, format="PNG")
    with pymupdf.open() as document:
        page = document.new_page(width=400, height=600)
        # A distinct title keeps each test's book, and so its stored data, separate.
        page.insert_text((30, 30), request.node.name)
        page.insert_image(pymupdf.Rect(100, 100, 300, 300), stream=buffer.getvalue())
        data = document.tobytes()
    response = client.post("/api/books", files={"file": ("Generated diagrams.pdf", data, "application/pdf")})
    assert response.status_code == 200, response.text
    return response.json()["id"]


def page(book):
    return client.get(f"/api/books/{book}/pages/0").json()


def test_pattern_finds_borderless_and_coloured_boards():
    for image in (board_image(border=False), board_image(border=False, light=235, dark=190), board_image(square=23)):
        found = find_boards(image)
        assert len(found) == 1
        x, y, w, h = found[0][0]
        side = image.shape[0] - 80
        assert abs(x - 40) <= 2 and abs(y - 40) <= 2 and abs(w - side) <= 3 and abs(h - side) <= 3
    assert not pattern_candidates(np.full((600, 500), 255, np.uint8), 88)


def test_grid_snaps_to_squares_and_rejects_text_like_noise():
    image = board_image(border=False)
    assert refine_grid(image, (46, 35, 310, 326)) == (40, 40, 320, 320)
    correlation, contrast = grid_quality(image, (40, 40, 320, 320))
    assert correlation > .99 and contrast > 90
    # One square off puts dark where light belongs.
    assert grid_quality(image, (80, 40, 320, 320))[0] < 0
    noise = np.random.default_rng(1).integers(0, 255, (400, 400), dtype=np.uint8)
    assert not find_boards(noise)


def test_orientation_and_uncertain_square_names():
    white_side = np.array([list(row) for row in rows(e1="K", e8="k", a2="P", b2="P", c2="P", a7="p", b7="p", c7="p")])
    assert facing(white_side) == "white"
    flipped = white_side[::-1, ::-1]
    assert facing(flipped) == "black"
    assert position_fen(flipped, "black") == position_fen(white_side, "white")
    confidences = np.ones(64); confidences[0] = .2; confidences[63] = .3
    assert uncertain_squares(confidences) == ["a1", "h8"]
    assert uncertain_squares(confidences, "black") == ["h8", "a1"]


def test_black_side_diagrams_are_recognised_without_flipping_pawn_races():
    def grid(**squares):
        return np.array([list(row) for row in rows(**squares)])
    # A middlegame printed from Black's side: only the kings and two pawns each are at home.
    seen_from_black = grid(g1="K", b8="k", g2="P", h2="P", e4="P", a7="p", b7="p", d5="p", d1="R", d8="r")[::-1, ::-1]
    assert facing(seen_from_black) == "black"
    # Both sides about to promote, kings in the middle: no reason to turn the board.
    race = grid(e5="K", e3="k", a7="P", b7="P", g2="p", h2="p")
    assert facing(race) == "white"
    assert facing(grid(e1="K", a2="P", a7="p")) == "white"


def test_stretched_diagram_images_are_found_in_page_coordinates():
    square = board_image(border=False)
    tall = cv2.resize(square, (square.shape[1], round(square.shape[0] * 1.32)), interpolation=cv2.INTER_AREA)
    assert not find_boards(tall)
    found = stretched_boards(tall, 1 / 1.32, [])
    assert len(found) == 1
    x, y, w, h = found[0][0]
    assert abs(x - 40) <= 2 and abs(w - 320) <= 3
    assert abs(y - 40 * 1.32) <= 3 and abs(h - 320 * 1.32) <= 5
    # A board already found the ordinary way is not reported twice.
    assert not stretched_boards(square, 1.0, find_boards(square))


def test_unread_diagram_is_shown_then_corrected_and_restored(book):
    diagram = page(book)["boards"][0]
    assert diagram["unread"] and diagram["rows"] == EMPTY and diagram["id"] == "p0-b0"
    url = f"/api/books/{book}/diagrams/p0-b0"
    fixed = client.put(url, json={"rows": rows(e1="K", e8="k", a2="P")})
    assert fixed.status_code == 200, fixed.text
    result = fixed.json()
    assert result["fen"] == "4k3/8/8/8/8/8/P7/4K3 w - - 0 1"
    assert result["corrected"] and not result["unread"] and not result["needsReview"]
    assert result["backgroundUrl"] != diagram["backgroundUrl"]
    assert {"wK", "bK", "wP"} <= set(result["sprites"])
    assert client.get(result["sprites"]["wK"]).status_code == 200
    assert page(book)["boards"][0]["fen"] == result["fen"]
    assert page(book)["boards"][0]["recognizedFen"] == diagram["fen"]
    restored = client.delete(url).json()
    assert restored["unread"] and restored["rows"] == EMPTY


def test_correction_must_be_a_playable_position(book):
    url = f"/api/books/{book}/diagrams/p0-b0"
    assert "white king" in client.put(url, json={"rows": rows(e8="k")}).json()["detail"]
    assert client.put(url, json={"rows": rows(e1="K", d1="K", e8="k")}).status_code == 400
    assert "pawn" in client.put(url, json={"rows": rows(e1="K", e8="k", a8="P")}).json()["detail"].lower()
    checked = rows(a1="R", e1="K", a8="k")
    assert "side to move" in client.put(url, json={"rows": checked, "turn": "w"}).json()["detail"]
    assert client.put(url, json={"rows": checked, "turn": "b"}).status_code == 200
    assert client.put(url, json={"rows": ["1111"] * 8}).status_code == 400
    assert client.put(f"/api/books/{book}/diagrams/p0-b7", json={"turn": "b"}).status_code == 404
    assert client.put(f"/api/books/{book}/diagrams/nonsense", json={"turn": "b"}).status_code == 404


def test_turn_and_orientation_are_remembered(book):
    url = f"/api/books/{book}/diagrams/p0-b0"
    client.put(url, json={"rows": rows(e1="K", e8="k", a2="P")})
    assert client.put(url, json={"turn": "b"}).json()["fen"].split()[1] == "b"
    saved = page(book)["boards"][0]
    assert saved["fen"].split()[1] == "b" and saved["turnSource"] == "reader"
    turned = client.put(url, json={"orientation": "black"}).json()
    assert turned["orientation"] == "black"
    assert turned["fen"].split()[0] == "3K4/7P/8/8/8/8/8/3k4"
    assert turned["fen"].split()[1] == "b"


def test_analysis_is_replayed_saved_and_bound_to_the_position(book):
    client.put(f"/api/books/{book}/diagrams/p0-b0", json={"rows": rows(e1="K", e8="k", a2="P")})
    root = page(book)["boards"][0]["fen"]
    url = f"/api/books/{book}/analysis/p0-b0"
    moves = [{"id": "a", "parent": None, "uci": "a2a4"}, {"id": "b", "parent": "a", "uci": "e8d7"},
             {"id": "c", "parent": None, "uci": "e1d2"}]
    saved = client.put(url, json={"rootFen": root, "nodes": moves, "current": "b"})
    assert saved.status_code == 200, saved.text
    assert [node["san"] for node in saved.json()["nodes"]] == ["a4", "Kd7", "Kd2"]
    board = chess.Board(root); board.push_uci("a2a4"); board.push_uci("e8d7")
    assert saved.json()["nodes"][1]["fen"] == board.fen()
    listed = client.get(f"/api/books/{book}/analysis?page=0").json()["analysis"]
    assert listed["p0-b0"]["w"]["current"] == "b" and len(listed["p0-b0"]["w"]["nodes"]) == 3

    illegal = [{"id": "a", "parent": None, "uci": "a2a5"}]
    assert client.put(url, json={"rootFen": root, "nodes": illegal}).status_code == 400
    orphan = [{"id": "a", "parent": "missing", "uci": "a2a4"}]
    assert client.put(url, json={"rootFen": root, "nodes": orphan}).status_code == 400
    other = "4k3/8/8/8/8/8/8/4K2R w - - 0 1"
    assert client.put(url, json={"rootFen": other, "nodes": []}).status_code == 409

    # A second tree for Black to move is kept beside the first.
    black_root = root.replace(" w ", " b ")
    client.put(url, json={"rootFen": black_root, "nodes": [{"id": "x", "parent": None, "uci": "e8e7"}]})
    assert set(client.get(f"/api/books/{book}/analysis?page=0").json()["analysis"]["p0-b0"]) == {"w", "b"}
    # Clearing one tree leaves the other.
    client.put(url, json={"rootFen": black_root, "nodes": []})
    assert set(client.get(f"/api/books/{book}/analysis?page=0").json()["analysis"]["p0-b0"]) == {"w"}
    # Analysis of a position that was later corrected is no longer offered.
    client.put(f"/api/books/{book}/diagrams/p0-b0", json={"rows": rows(e1="K", e8="k", h2="P")})
    assert client.get(f"/api/books/{book}/analysis?page=0").json()["analysis"]["p0-b0"] == {}


def test_linked_passage_starts_from_the_corrected_position(book):
    fen = client.put(f"/api/books/{book}/diagrams/p0-b0", json={"rows": rows(e1="K", e8="k", a2="P")}).json()["fen"]
    body = {"diagramId": "p0-b0", "boardPage": 0, "sourcePage": 0, "fen": fen, "text": "1. a4 Kd7", "mode": "local"}
    result = client.post(f"/api/books/{book}/lines/interpret", json=body)
    assert result.status_code == 200, result.text
    assert [move["san"] for move in result.json()["moves"]] == ["a4", "Kd7"]
    url = f"/api/books/{book}/lines"
    draft = result.json()["draftId"]
    saved = client.post(url, json={"draftId": draft}).json()
    corrected = client.put(f"/api/books/{book}/diagrams/p0-b0", json={"rows": rows(e1="K", e8="k", h2="P")}).json()
    assert client.get(url).json()["links"][0]["reviewReason"] == "position_changed"
    assert client.post(url, json={"draftId": draft}).status_code == 409
    replacement = client.post(f"{url}/interpret", json={**body, "fen": corrected["fen"], "text": "1. h4 Kd7"}).json()
    updated = client.post(url, json={"draftId": replacement["draftId"], "replaceId": saved["id"]})
    assert updated.status_code == 200, updated.text
    assert updated.json()["id"] == saved["id"]
    assert client.get(url).json()["links"] == [updated.json()]


def test_diagram_ids_survive_detector_order_and_unread_changes(tmp_path):
    reader.write_json(tmp_path / "page-0-v3.json", {"width": 600, "height": 800, "boards": [
        {"id": "p0-b0", "rect": [30, 420, 160, 160]},
        {"id": "p0-b1", "rect": [30, 220, 160, 160], "unread": True},
    ]})
    found = [{"rect": [30, 20, 160, 160]}, {"rect": [32, 222, 158, 158]}, {"rect": [30, 420, 160, 160]}]
    identify_diagrams(tmp_path, 0, found, 600, 800)
    assert [board["id"] for board in found] == ["p0-b2", "p0-b1", "p0-b0"]
    # A diagram disappearing does not free its ID for the next new diagram.
    remaining = [{"rect": [30, 20, 160, 160]}, {"rect": [300, 420, 160, 160]}]
    identify_diagrams(tmp_path, 0, remaining, 600, 800)
    assert [board["id"] for board in remaining] == ["p0-b2", "p0-b3"]


def test_library_lists_books_once_and_keeps_one_copy(book):
    listed = client.get("/api/books").json()["books"]
    assert [item["id"] for item in listed].count(book) == 1
    assert all("source" not in item for item in listed)
    uploads = reader.DATA / "uploads"
    before = len(list(uploads.iterdir()))
    source = reader.read_json(reader.DATA / book / "book.json", {})["source"]
    with open(source, "rb") as stream:
        again = client.post("/api/books", files={"file": ("Same book.pdf", stream.read(), "application/pdf")})
    assert again.json()["id"] == book
    assert len(list(uploads.iterdir())) == before
    opened = client.get(f"/api/books/{book}").json()
    assert client.get("/api/books").json()["books"][0]["id"] == opened["id"]


def test_artwork_scan_runs_once_and_shares_confirmed_pieces(book, monkeypatch):
    status = client.get(f"/api/books/{book}/artwork").json()
    assert len(status["missing"]) == 12 and not status["scanning"]
    monkeypatch.setenv("CHESSLEAF_ART_SCAN", "1")
    reader.scan_artwork(book)
    scan_key=str(reader.DATA/book)
    reader._scans[scan_key].join(timeout=30)
    assert reader.book_artwork(reader.DATA / book)["scanned"]
    reader._scans.pop(scan_key)
    reader.scan_artwork(book)
    assert scan_key not in reader._scans
    # A book taught by an earlier learner is taught again on its next opening.
    glyph_file = reader.DATA / book / "glyphs.json"
    reader.write_json(glyph_file, {"generation": 4, "boards": 9, "changed": 3})
    reader.scan_artwork(book)
    reader._scans.pop(scan_key).join(timeout=30)
    taught = reader.read_json(glyph_file, {})
    assert taught["learner"] == reader.glyphs.VERSION and taught["last"] >= 4
    # A reader-confirmed position teaches the book its pieces.
    client.put(f"/api/books/{book}/diagrams/p0-b0", json={"rows": rows(e1="K", e8="k", a2="P")})
    assert set(client.get(f"/api/books/{book}/artwork").json()["pieces"]) == {"wK", "wP", "bK"}
