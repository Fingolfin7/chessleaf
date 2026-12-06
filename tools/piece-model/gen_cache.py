"""Pre-render synthetic boards to disk so training is not bound by drawing.

    python tools/piece-model/gen_cache.py OUT START COUNT [--procs 8] [--holdout]
Writes OUT/<n>.jpg (board with margin), OUT/<n>.mask.png, OUT/<n>.json (labels, grid rect, style).
"""
import argparse
import json
import os
import random
import sys
from multiprocessing import Pool

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import synth
from data import HOLDOUT_SETS

SETS = None


def init(pack, holdout, positions):
    global SETS, POS
    SETS = [s for s in synth.load_sets(pack) if (s.name in HOLDOUT_SETS) == holdout]
    POS = positions


def one(args):
    out, n = args
    if os.path.exists(f"{out}/{n}.json"):
        return
    rng = random.Random(n * 7919 + 17)
    img, labels, sil, rect, st = synth.make_board(rng, SETS, POS)
    cv2.imwrite(f"{out}/{n}.jpg", cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 94])
    cv2.imwrite(f"{out}/{n}.mask.png", np.clip(sil * 255, 0, 255).astype(np.uint8))
    # Written last and renamed into place, so a board's .json means it is complete.
    with open(f"{out}/{n}.json.tmp", "w") as fh:
        json.dump({"labels": "".join(labels), "rect": [int(v) for v in rect], "set": st.set.name, "dark": st.dark_kind, "on_dark": st.on_dark}, fh)
    os.replace(f"{out}/{n}.json.tmp", f"{out}/{n}.json")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("start", type=int)
    ap.add_argument("count", type=int)
    ap.add_argument("--procs", type=int, default=8)
    ap.add_argument("--holdout", action="store_true")
    ap.add_argument("--positions", help="text file, one 64-label string per line")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    positions = [l.strip() for l in open(a.positions)] if a.positions else None
    with Pool(a.procs, initializer=init, initargs=("tmp/piece-data/pack", a.holdout, positions)) as pool:
        for i, _ in enumerate(pool.imap_unordered(one, [(a.out, n) for n in range(a.start, a.start + a.count)], chunksize=8)):
            if i % 2000 == 0:
                print(i, flush=True)
