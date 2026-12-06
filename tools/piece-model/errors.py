"""Sheets of the boards a prediction file gets wrong on the held-out hand labels.

    python tools/piece-model/errors.py PRED.jsonl OUT_DIR
Each board shows the truth tags, with a red frame and the prediction's tag
on every square it got wrong.
"""
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from score import load_truth
from sheet import board_sheet

ROOT = "tmp/piece-data"


def main():
    pred_path, out = sys.argv[1:3]
    os.makedirs(out, exist_ok=True)
    pred = {(r["book"], r["id"]): r["labels"] for r in (json.loads(l) for l in open(pred_path))}
    recs = {}
    boards = []
    for (book, bid), t in sorted(load_truth().items()):
        p = pred.get((book, bid))
        if t == "skip" or p is None or p == t:
            continue
        if book not in recs:
            recs[book] = {r["id"]: r for r in (json.loads(l) for l in open(f"{ROOT}/real/{book}/boards.jsonl") if l.strip())}
        boards.append(board_sheet(f"{ROOT}/real/{book}/{bid}.png", recs[book][bid]["inner"], t, other=p, side=480, title=f"{book[:40]} {bid}"))
    for k in range(0, len(boards), 4):
        g = boards[k:k + 4]
        while len(g) < 4:
            g.append(np.full_like(boards[0], 255))
        sheet = np.concatenate([np.concatenate(g[:2], 1), np.concatenate(g[2:], 1)], 0)
        cv2.imwrite(f"{out}/e{k // 4:02d}.png", cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR))
    print(len(boards), "wrong boards")


if __name__ == "__main__":
    main()
