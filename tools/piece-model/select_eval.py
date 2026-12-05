"""Choose the held-out test diagrams: up to N per held-out book, spread
evenly over everything the board finder found (read, flagged or unread).

    python tools/piece-model/select_eval.py OUT.jsonl [--per-book 12]
Each line: {book, id, labels (the current engine's final reading, the proposal to review)}.
"""
import argparse
import json
import os
import random
import sys

sys.path.insert(0, os.path.dirname(__file__))
import data

ap = argparse.ArgumentParser()
ap.add_argument("out")
ap.add_argument("--per-book", type=int, default=12)
a = ap.parse_args()
root = "tmp/piece-data/real"
rows = []
for book in sorted(os.listdir(root)):
    if not data.held_out(book) or not os.path.exists(f"{root}/{book}/boards.jsonl"):
        continue
    recs = [json.loads(l) for l in open(f"{root}/{book}/boards.jsonl") if l.strip()]
    rng = random.Random(book)
    rng.shuffle(recs)
    for r in sorted(recs[: a.per_book], key=lambda r: (r["page"], r["id"])):
        f = r.get("final")
        rows.append({"book": book, "id": r["id"], "labels": f["labels"] if f else r["raw"]})
with open(a.out, "w") as out:
    for row in rows:
        out.write(json.dumps(row) + "\n")
print(len(rows), "boards")
