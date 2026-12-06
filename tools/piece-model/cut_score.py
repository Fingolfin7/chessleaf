"""Compare piece cut-outs with true silhouettes, square by square.

    python tools/piece-model/cut_score.py synth CKPT
Uses tmp/piece-data/cut/synth-list.jsonl (grid pictures, true labels and
<key>.gt.png silhouettes), the engine's masks in cut/synth-engine/, and runs
the model checkpoint for its own masks. Reports, over every piece square:
mean IoU, the share of cut-outs that are good (IoU >= 0.9) and broken
(IoU < 0.7), by square shade and dark-square style.
"""
import json
import os
import sys
from collections import defaultdict

import cv2
import numpy as np
import torch

sys.path.insert(0, os.path.dirname(__file__))
from predict import load

S = 64


def ious(pred, gt, labels):
    out = []
    for r in range(8):
        for c in range(8):
            if labels[r * 8 + c] == "1":
                continue
            p = pred[r * S:(r + 1) * S, c * S:(c + 1) * S] > 127
            g = gt[r * S:(r + 1) * S, c * S:(c + 1) * S] > 127
            u = (p | g).sum()
            out.append(((r + c) % 2, (p & g).sum() / u if u else 1.0))
    return out


def model_masks(ckpt, images):
    model = load(ckpt)
    out = []
    with torch.no_grad():
        for i in range(0, len(images), 2):
            x = torch.stack([torch.from_numpy(cv2.cvtColor(cv2.imread(p), cv2.COLOR_BGR2RGB)).permute(2, 0, 1) for p in images[i:i + 2]]).cuda().float() / 255
            with torch.autocast("cuda", dtype=torch.bfloat16):
                _, m = model(x)
            out.extend(((torch.sigmoid(m.float()) > 0.5).squeeze(1).cpu().numpy() * 255).astype(np.uint8))
    return out


def summary(name, rows):
    v = np.array([x for _, _, x in rows])
    print(f"  {name:28s} mean IoU {v.mean():.3f}   good (>=0.9) {100 * (v >= 0.9).mean():5.1f}%   broken (<0.7) {100 * (v < 0.7).mean():5.1f}%   n={len(v)}")


def main():
    ckpt = sys.argv[2]
    items = [json.loads(l) for l in open("tmp/piece-data/cut/synth-list.jsonl")]
    # Boards whose validation record has since been regenerated are skipped.
    items = [it for it in items if os.path.exists(f"tmp/piece-data/synth-val/{it['key']}.json")]
    meta = {it["key"]: json.load(open(f"tmp/piece-data/synth-val/{it['key']}.json")) for it in items}
    pm = model_masks(ckpt, [it["image"] for it in items])
    res = {"engine cutPiece": [], "model": []}
    for it, m in zip(items, pm):
        gt = cv2.imread(it["image"].replace(".png", ".gt.png"), 0)
        eng = cv2.imread(f"tmp/piece-data/cut/synth-engine/{it['key']}.png", 0)
        style = meta[it["key"]]["dark"]
        for name, pred in (("engine cutPiece", eng), ("model", m)):
            res[name].extend((style, shade, v) for shade, v in ious(pred, gt, it["labels"]))
    for name, rows in res.items():
        print(name)
        summary("all pieces", rows)
        summary("light squares", [r for r in rows if r[1] == 0])
        summary("dark squares", [r for r in rows if r[1] == 1])
        for style in sorted({r[0] for r in rows}):
            summary(f"dark squares, {style}", [r for r in rows if r[1] == 1 and r[0] == style])


if __name__ == "__main__":
    main()
