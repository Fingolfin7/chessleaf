"""Score readings against the hand labels.

    python tools/piece-model/score.py [PRED.jsonl ...] [--detail] [--all]
Only held-out books are scored unless --all is given.
The engine's own readings (raw tile model, and final with the book's glyphs)
are always scored; each PRED file (from predict.py) is scored as well.
Boards labelled "skip" are not scored. Boards the board finder misframed
carry their true position, so reading from the engine's frame fails on
them unless the frame is corrected (pipeline.py).
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from data import held_out
from collections import defaultdict

ROOT = "tmp/piece-data"


def load_truth(all_books=False):
    """Hand labels of the held-out books (training books too with all_books)."""
    truth = {}
    for f in os.listdir(f"{ROOT}/labels"):
        book = f[:-5]
        if not all_books and not held_out(book):
            continue
        for k, v in json.load(open(f"{ROOT}/labels/{f}")).items():
            truth[(book, k)] = v
    return truth


def engine_readings():
    out = {"engine (tile model)": {}, "engine (tile model + book glyphs)": {}}
    for book in os.listdir(f"{ROOT}/real"):
        p = f"{ROOT}/real/{book}/boards.jsonl"
        if not os.path.exists(p):
            continue
        for l in open(p):
            if not l.strip():
                continue
            r = json.loads(l)
            out["engine (tile model)"][(book, r["id"])] = r["raw"]
            f = r.get("final")
            out["engine (tile model + book glyphs)"][(book, r["id"])] = f["labels"] if f else r["raw"]
    return out


def score(name, pred, truth, detail=False):
    per_book = defaultdict(lambda: [0, 0, 0, 0])  # boards, wrong boards, squares wrong, missing
    confusions = defaultdict(int)
    skipped = 0
    for key, t in truth.items():
        if t == "skip":
            skipped += 1
            continue
        p = pred.get(key)
        b = per_book[key[0]]
        b[0] += 1
        if p is None:
            b[3] += 1
            b[1] += 1
            continue
        wrong = [(t[i], p[i]) for i in range(64) if t[i] != p[i]]
        b[2] += len(wrong)
        b[1] += bool(wrong)
        for w in wrong:
            confusions[w] += 1
    boards = sum(v[0] for v in per_book.values())
    bad = sum(v[1] for v in per_book.values())
    sq = sum(v[2] for v in per_book.values())
    missing = sum(v[3] for v in per_book.values())
    print(f"{name}: {boards - bad}/{boards} boards exactly right ({100 * (boards - bad) / boards:.1f}%), "
          f"{sq} wrong squares of {boards * 64} ({100 * sq / boards / 64:.2f}%)" + (f", {missing} not found or not read" if missing else ""))
    if detail:
        for book, (n, wb, ws, miss) in sorted(per_book.items()):
            print(f"    {book[:50]:50s} {n - wb:3d}/{n:<3d} right, {ws:3d} squares wrong")
        top = sorted(confusions.items(), key=lambda kv: -kv[1])[:12]
        print("    commonest errors (truth->read):", ", ".join(f"{a}->{b} x{c}" for (a, b), c in top))
    return boards, bad, sq


if __name__ == "__main__":
    detail = "--detail" in sys.argv
    files = [a for a in sys.argv[1:] if not a.startswith("--")]
    truth = load_truth("--all" in sys.argv)
    print(f"{len(truth)} hand-labelled boards, {sum(v == 'skip' for v in truth.values())} skipped as misframed or unreadable\n")
    for name, pred in engine_readings().items():
        score(name, pred, truth, detail)
    for f in files:
        pred = {}
        for l in open(f):
            r = json.loads(l)
            # End-to-end runs mark boards that were not found or not read; a
            # board unread only for want of kings was still read.
            if r.get("labels") and (not r.get("unread") or r.get("kingless")):
                pred[(r["book"], r["id"])] = r["labels"]
        score(os.path.basename(f), pred, truth, detail)
