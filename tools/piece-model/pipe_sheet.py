"""Review sheets for pipeline.py output: each board cropped where the grid
head put it, with the reading tagged (and a second reading framed in red).

    python tools/piece-model/pipe_sheet.py PIPE.jsonl OUT_DIR book:id ... | --wrong [OTHER.jsonl]
"""
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from score import load_truth
from sheet import board_sheet

pipe, out, *rest = sys.argv[1:]
os.makedirs(out, exist_ok=True)
rows = {(r["book"], r["id"]): r for r in map(json.loads, open(pipe))}
if rest and rest[0] == "--wrong":
    truth = load_truth()
    keys = [k for k, t in truth.items() if k in rows and (t == "skip" or rows[k]["labels"] != t)]
    other = {k: (t if t != "skip" else None) for k, t in truth.items()}
else:
    keys = [tuple(a.split(":")) for a in rest]
    keys = [next(k for k in rows if k[0].startswith(b) and k[1] == i) for b, i in keys]
    other = {}
ims = []
for k in keys:
    r = rows[k]
    ims.append(board_sheet(f"tmp/piece-data/wide/{k[0]}/{k[1]}.png", r["rect"], r["labels"], other=other.get(k), side=400, title=f"{k[0][:28]} {k[1]} moved {r['moved']}"))
for n in range(0, len(ims), 4):
    g = ims[n:n + 4]
    while len(g) < 4:
        g.append(np.full_like(ims[0], 255))
    cv2.imwrite(f"{out}/p{n // 4:02d}.png", cv2.cvtColor(np.concatenate([np.concatenate(g[:2], 1), np.concatenate(g[2:], 1)], 0), cv2.COLOR_RGB2BGR))
print(len(ims), "boards")
