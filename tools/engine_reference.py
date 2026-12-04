"""Reference readings from the Python engine, to compare with the TypeScript port.

For each book, pages are sampled in the artwork scan's order. Every page is
read, the book's glyphs are learned from the first confident boards exactly
as the artwork scan does, and each page is finished both without and with
them. Hashes of the rendered page, the board squares, and the recovered
artwork let differences be traced to rendering or to recognition.

Output holds positions from the books, so it belongs in the ignored tmp/.

    python tools/engine_reference.py BOOKS_DIR tmp/engine-compare/python
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

GLYPH_BOARDS = 32
ART_PAGES = 3  # Pages whose artwork is also kept as raw pixels
FORMATS = {".pdf", ".epub", ".mobi"}


def sha1(array: np.ndarray) -> str:
    return hashlib.sha1(np.ascontiguousarray(array).tobytes()).hexdigest()


def page_order(count: int, limit: int) -> list[int]:
    return list(dict.fromkeys(int(((step + 1) * 0.6180339887) % 1 * count) for step in range(min(limit, count))))


def summary(board: dict) -> dict:
    return {
        "rect": [int(v) for v in board["rect"]],
        "rows": "/".join("".join(row) for row in board["labels"]),
        "fen": board["fen"],
        "orientation": board["orientation"],
        "turnSource": board["turnSource"],
        "needsReview": bool(board["needsReview"]),
        "unread": bool(board.get("unread", False)),
        "uncertain": board["uncertain"],
        "confidence": round(float(board["confidence"]), 5),
        "meanConfidence": round(float(board["meanConfidence"]), 5),
    }


def read_book(path: Path, limit: int, destination: Path) -> dict:
    import pymupdf
    from PIL import Image
    from server import glyphs
    from server.recognition import finish_boards, page_scale, read_page, recover_art

    started = time.perf_counter()
    document = pymupdf.open(stream=path.read_bytes(), filetype=path.suffix[1:])
    if document.is_reflowable:
        document.layout(width=672, height=1032, fontsize=13)
    count = len(document)
    pages = []
    held = []
    samples = []
    for index in page_order(count, limit):
        began = time.perf_counter()
        page = document[index]
        scale = page_scale(page.rect.width, page.rect.height)
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), colorspace=pymupdf.csRGB, alpha=False)
        rgb = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 3)
        details = []

        def detail(rect):
            x, y, w, h = rect
            zoom = min(4, glyphs.TILE * 12 / max(w, h))
            if zoom <= 1.2:
                details.append(None)
                return None
            left, top = page.rect.x0, page.rect.y0
            clip = pymupdf.Rect(left + x / scale, top + y / scale, left + (x + w) / scale, top + (y + h) / scale)
            sharp = page.get_pixmap(matrix=pymupdf.Matrix(scale * zoom, scale * zoom), clip=clip, colorspace=pymupdf.csGRAY, alpha=False)
            crop = np.frombuffer(sharp.samples, np.uint8).reshape(sharp.height, sharp.width)
            details.append([int(sharp.width), int(sharp.height), sha1(crop)])
            return crop

        stretches = set()
        for picture in page.get_image_info():
            left, top, right, bottom = picture["bbox"]
            if min(right - left, bottom - top) < 60 or not picture["width"] or not picture["height"]:
                continue
            factor = ((right - left) / (bottom - top)) / (picture["width"] / picture["height"])
            if .5 < factor < 2 and abs(factor - 1) > .06:
                stretches.add(round(factor, 2))
        stretches = tuple(sorted(stretches)[:3])
        candidates, raw = read_page(rgb, detail, stretches)
        diagnostics: dict = {}
        detected = finish_boards(candidates, raw, diagnostics, None)
        unread = diagnostics.get("unread", [])
        for board in [*detected, *unread]:
            if len(samples) < GLYPH_BOARDS and board["meanConfidence"] >= .75:
                samples.append((board["tiles"], board["read"]))
        art = []
        with tempfile.TemporaryDirectory() as folder:
            for number, board in enumerate(detected):
                result = recover_art(rgb, board, Path(folder), f"b{number}")
                def load(name, part=None):
                    pixels = np.array(Image.open(Path(folder) / name))
                    if len(pages) < ART_PAGES:
                        dump = destination / "art" / book_key(path)
                        dump.mkdir(parents=True, exist_ok=True)
                        pixels.tofile(dump / f"p{index}-b{number}-{part}.bin")
                    return sha1(pixels)
                art.append({
                    "original": load(result["originalUrl"], "original"),
                    "background": load(result["backgroundUrl"], "background"),
                    "sprites": {key: load(name, key) for key, name in sorted(result["sprites"].items())},
                    "scores": {key: round(value, 4) for key, value in sorted(result["scores"].items())},
                })
        seconds = time.perf_counter() - began
        pages.append({
            "index": index,
            "width": pix.width,
            "height": pix.height,
            "scale": scale,
            "render": sha1(rgb),
            "stretches": list(stretches),
            "candidates": candidates,
            "raw": [{
                "rect": [int(v) for v in board["rect"]],
                "read": "/".join("".join(row) for row in board["labels"]),
                "confidences": [round(float(v), 5) for v in board["confidences"]],
                "correlation": round(float(board["correlation"]), 5),
                "tiles": sha1(board["tiles"]),
            } for board in raw],
            "details": details,
            "pass1": [summary(board) for board in [*detected, *unread]],
            "art": art,
            "seconds": round(seconds, 3),
        })
        held.append((candidates, raw))
    model = glyphs.learn(samples) if len(samples) >= 6 else {}
    for page, (candidates, raw) in zip(pages, held):
        diagnostics = {}
        detected = finish_boards(candidates, raw, diagnostics, model)
        page["pass2"] = [summary(board) for board in [*detected, *diagnostics.get("unread", [])]]
    return {
        "book": path.name,
        "pageCount": count,
        "samples": len(samples),
        "glyphs": {key: {name: (round(float(group[name]), 5) if name in ("offset", "spread") else int(group[name]))
                         for name in ("offset", "spread", "changed", "better", "worse", "count")}
                   for key, group in sorted(model.items())},
        "pages": pages,
        "seconds": round(time.perf_counter() - started, 1),
    }


def book_key(path: Path) -> str:
    return hashlib.sha1(path.name.encode()).hexdigest()[:12]


def run(path: Path, destination: Path, limit: int) -> str:
    target = destination / (book_key(path) + ".json")
    if target.exists():
        return f"cached {path.name}"
    try:
        result = read_book(path, limit, destination)
    except Exception as exc:  # A damaged book is reported, not fatal.
        result = {"book": path.name, "error": f"{type(exc).__name__}: {exc}"}
    target.write_text(json.dumps(result), encoding="utf-8")
    return f"{result.get('seconds', '-')}s {path.name}"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("books", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--limit", type=int, default=80, help="pages sampled per book")
    parser.add_argument("--workers", type=int, default=5)
    parser.add_argument("--only", help="substring of the book file names to read")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    books = sorted(p for p in args.books.iterdir() if p.suffix.lower() in FORMATS and (not args.only or args.only in p.name))
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        jobs = [pool.submit(run, book, args.output, args.limit) for book in books]
        for number, job in enumerate(as_completed(jobs), 1):
            print(f"[{number}/{len(books)}] {job.result()}", flush=True)


if __name__ == "__main__":
    main()
