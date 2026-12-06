"""Read boards the way the app would with the model: start from the engine's
frame, let the grid head correct it (a few rounds), then read the squares.

    python tools/piece-model/pipeline.py CKPT OUT.jsonl [--rounds 3] [--no-grid]
Uses tmp/piece-data/wide (from wide.ts): pictures with 2.5 squares of margin
around the engine's frame. Each line: {book, id, labels, conf, rect (final
grid as fractions of the wide picture), moved (squares the grid moved)}.
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np
import torch

sys.path.insert(0, os.path.dirname(__file__))
import data
from predict import load

WIDE = "tmp/piece-data/wide"


def crop(img, rect):
    """rect x, y, w, h in pixels -> 512 crop and its affine."""
    x, y, w, h = rect
    src = np.float32([[x, y], [x + w, y], [x, y + h]])
    dst = np.float32([[0, 0], [data.SIZE, 0], [0, data.SIZE]])
    m = cv2.getAffineTransform(src, dst)
    interp = cv2.INTER_AREA if w > data.SIZE else cv2.INTER_LINEAR
    return cv2.warpAffine(img, m, (data.SIZE, data.SIZE), flags=interp, borderMode=cv2.BORDER_CONSTANT, borderValue=(255, 255, 255))


@torch.no_grad()
def run(model, img, rect, rounds, use_grid, tta=0.0):
    moved = 0.0
    for k in range(rounds + 1):
        x = torch.from_numpy(crop(img, rect)).permute(2, 0, 1)[None].cuda().float() / 255
        with torch.autocast("cuda", dtype=torch.bfloat16):
            logits, _, box = model(x, with_mask=False, with_grid=True)
        probs = logits.float().softmax(-1)[0]
        if not use_grid or k == rounds:
            break
        x0, y0, x1, y1 = box.float()[0].tolist()
        w, h = rect[2], rect[3]
        new = [rect[0] + x0 * w, rect[1] + y0 * h, (x1 - x0) * w, (y1 - y0) * h]
        # Keep it square-ish and sane.
        if not (0.6 < new[2] / w < 1.6 and 0.6 < new[3] / h < 1.6):
            break
        shift = max(abs(new[0] - rect[0]), abs(new[1] - rect[1]), abs(new[0] + new[2] - rect[0] - w), abs(new[1] + new[3] - rect[1] - h)) / (w / 8)
        # The squares are read well within a quarter square of the grid, so
        # only a clear misframe is corrected, then refined.
        if shift < (0.12 if moved == 0 else 0.04):
            break
        moved += shift
        rect = new
    if tta:
        # Average a few looks at frames nudged by a fraction of a square.
        x, y, w, h = rect
        d = w / 8 * tta
        for dx, dy, dw in ((d, 0, 0), (-d, 0, 0), (0, d, 0), (0, -d, 0))[:4]:
            xx = torch.from_numpy(crop(img, [x + dx, y + dy, w + dw, h + dw])).permute(2, 0, 1)[None].cuda().float() / 255
            with torch.autocast("cuda", dtype=torch.bfloat16):
                logits, _, _ = model(xx, with_mask=False, with_grid=True)
            probs = probs + logits.float().softmax(-1)[0]
        probs = probs / 5
    return probs.cpu().numpy(), rect, moved


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt")
    ap.add_argument("out")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--no-grid", action="store_true")
    ap.add_argument("--tta", type=float, default=0.0, help="also average looks nudged by this many squares")
    a = ap.parse_args()
    model = load(a.ckpt)
    with open(a.out, "w") as out:
        for line in open(f"{WIDE}/wide.jsonl"):
            if not line.strip():
                continue
            r = json.loads(line)
            img = cv2.cvtColor(cv2.imread(f"{WIDE}/{r['book']}/{r['id']}.png"), cv2.COLOR_BGR2RGB)
            H, W = img.shape[:2]
            fx, fy, fw, fh = r["inner"]
            probs, rect, moved = run(model, img, [fx * W, fy * H, fw * W, fh * H], a.rounds, not a.no_grid, a.tta)
            idx = probs.argmax(-1)
            out.write(json.dumps({"book": r["book"], "id": r["id"], "labels": "".join(data.LABELS[k] for k in idx),
                                  "conf": [round(float(v), 4) for v in probs.max(-1)],
                                  "rect": [rect[0] / W, rect[1] / H, rect[2] / W, rect[3] / H], "moved": round(moved, 3)}) + "\n")


if __name__ == "__main__":
    main()
