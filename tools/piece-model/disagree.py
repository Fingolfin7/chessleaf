"""Active learning on the training books: show every square where the model
and the engine's pseudo label disagree, for a person to settle.

  make:  python disagree.py make NAME PRED.jsonl [--limit 600]
         writes tmp/piece-data/review/NAME/dNNN.png: numbered tiles, each
         captioned "E:<engine> M:<model>", and NAME/squares.jsonl
  apply: python disagree.py apply NAME
         reads NAME/answers.txt, lines "<n> E" (engine right), "<n> M" (model
         right), "<n> <label>" (both wrong; label from "1KQRBNPkqrbnp"), or
         "<n> ?" (cannot tell: the board is dropped from training).
         Every board whose squares were all answered becomes a hand label.
"""
import json
import os
import random
import sys
from collections import defaultdict

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import data

ROOT = "tmp/piece-data"
SQ = 112


def records(book):
    return {r["id"]: r for r in (json.loads(l) for l in open(f"{ROOT}/real/{book}/boards.jsonl") if l.strip())}


def make(name, pred_path, limit):
    out = f"{ROOT}/review/{name}"
    os.makedirs(out, exist_ok=True)
    preds = [json.loads(l) for l in open(pred_path)]
    squares = []
    cache = {}
    for p in preds:
        if data.held_out(p["book"]):
            continue
        rec = cache.setdefault(p["book"], records(p["book"]))[p["id"]]
        f = rec.get("final")
        if not f or f["unread"] or f["review"] or f["mean"] < 0.9:
            continue  # only boards that are used as pseudo labels
        for i in range(64):
            if f["labels"][i] != p["labels"][i]:
                squares.append({"book": p["book"], "id": p["id"], "sq": i, "E": f["labels"][i], "M": p["labels"][i], "conf": p["conf"][i]})
    random.Random(0).shuffle(squares)
    # Whole boards: keep every disagreement of each chosen board.
    by_board = defaultdict(list)
    for s in squares:
        by_board[(s["book"], s["id"])].append(s)
    chosen = []
    for key, ss in by_board.items():
        if len(chosen) + len(ss) > limit:
            continue
        chosen.extend(ss)
    print(f"{len(squares)} disagreeing squares on {len(by_board)} pseudo-labelled boards; showing {len(chosen)}")
    with open(f"{out}/squares.jsonl", "w") as fh:
        for n, s in enumerate(chosen):
            fh.write(json.dumps({"n": n, **s}) + "\n")
    tiles = []
    for n, s in enumerate(chosen):
        rec = cache[s["book"]][s["id"]]
        img, rect = data.board_crop(f"{ROOT}/real/{s['book']}/{s['id']}.png", rec["inner"])
        crop, _ = data.jitter_crop(img, rect, random.Random(0), 0, 0, out=SQ * 8)
        r, c = divmod(s["sq"], 8)
        pad = SQ // 6
        big = np.pad(crop, ((pad, pad), (pad, pad), (0, 0)), constant_values=255)
        t = big[r * SQ:r * SQ + SQ + 2 * pad, c * SQ:c * SQ + SQ + 2 * pad].copy()
        cv2.rectangle(t, (pad, pad), (pad + SQ, pad + SQ), (0, 170, 255), 1)
        t = np.pad(t, ((20, 0), (0, 3), (0, 0)), constant_values=255)
        cv2.putText(t, f"{n} E:{s['E']} M:{s['M']}", (2, 15), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (200, 0, 0), 1)
        tiles.append(t)
    per = 30
    for k in range(0, len(tiles), per):
        group = tiles[k:k + per]
        while len(group) % 6:
            group.append(np.full_like(tiles[0], 255))
        sheet = np.concatenate([np.concatenate(group[i:i + 6], 1) for i in range(0, len(group), 6)], 0)
        cv2.imwrite(f"{out}/d{k // per:03d}.png", cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR))


def apply(name):
    out = f"{ROOT}/review/{name}"
    squares = {s["n"]: s for s in (json.loads(l) for l in open(f"{out}/squares.jsonl"))}
    answers = {}
    for line in open(f"{out}/answers.txt"):
        line = line.split("#")[0].strip()
        if line:
            n, a = line.split()
            answers[int(n)] = a
    boards = defaultdict(list)
    for n, s in squares.items():
        boards[(s["book"], s["id"])].append((s, answers.get(n)))
    labelled = defaultdict(dict)
    stats = defaultdict(int)
    for (book, bid), items in boards.items():
        if any(a is None for _, a in items):
            continue
        if any(a == "?" for _, a in items):
            labelled[book][bid] = "skip"
            stats["dropped"] += 1
            continue
        labels = list(records(book)[bid]["final"]["labels"])
        for s, a in items:
            stats[a if a in "EM" else "other"] += 1
            labels[s["sq"]] = s["E"] if a == "E" else s["M"] if a == "M" else a
        labelled[book][bid] = "".join(labels)
    os.makedirs(f"{ROOT}/labels", exist_ok=True)
    for book, new in labelled.items():
        path = f"{ROOT}/labels/{book}.json"
        cur = json.load(open(path)) if os.path.exists(path) else {}
        cur.update(new)
        json.dump(cur, open(path, "w"), indent=0)
    print(dict(stats), sum(len(v) for v in labelled.values()), "boards labelled")


if __name__ == "__main__":
    if sys.argv[1] == "make":
        lim = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else 600
        make(sys.argv[2], sys.argv[3], lim)
    else:
        apply(sys.argv[2])
