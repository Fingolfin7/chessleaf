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
def look(model, img, rect):
    x = torch.from_numpy(crop(img, rect)).permute(2, 0, 1)[None].cuda().float() / 255
    with torch.autocast("cuda", dtype=torch.bfloat16):
        logits, _, box = model(x, with_mask=False, with_grid=True)
    return logits.float().softmax(-1)[0], box.float()[0].tolist()


def moved_to(rect, box):
    """The frame the grid head points to, and how far that is (in squares)."""
    x0, y0, x1, y1 = box
    x, y, w, h = rect
    new = [x + x0 * w, y + y0 * h, (x1 - x0) * w, (y1 - y0) * h]
    shift = max(abs(new[0] - x), abs(new[1] - y), abs(new[0] + new[2] - x - w), abs(new[1] + new[3] - y - h)) / (w / 8)
    return new, shift


def settle(model, img, rect, rounds):
    """Follow the grid head until it is content. Returns probs, frame, distance moved, last residual."""
    moved = 0.0
    probs, box = look(model, img, rect)
    new, shift = moved_to(rect, box)
    for k in range(rounds):
        w, h = rect[2], rect[3]
        # Keep it square-ish and sane.
        if not (0.6 < new[2] / w < 1.6 and 0.6 < new[3] / h < 1.6):
            break
        # The squares are read well within a quarter square of the grid, so
        # only a clear misframe is corrected, then refined.
        if shift < (0.12 if moved == 0 else 0.04):
            break
        moved += shift
        rect = new
        probs, box = look(model, img, rect)
        new, shift = moved_to(rect, box)
    return probs, rect, moved, shift


def run(model, img, rect, rounds, use_grid, tta=0.0, lattice=False):
    if not use_grid:
        probs, _ = look(model, img, rect)
        return probs.cpu().numpy(), rect, 0.0
    probs, final, moved, resid = settle(model, img, rect, rounds)
    aspect = (final[2] / final[3]) / (rect[2] / rect[3])
    if lattice and (resid >= 0.12 or moved >= 0.75 or abs(aspect - 1) > 0.04):
        # The head did not settle cleanly. A frame off by whole squares looks
        # much like the true one, so try whole-square shifts of the found
        # frame and keep the one the head is surest of.
        x, y, w, h = rect
        trial = {}
        for axis in (0, 1):
            for k in (-2, -1, 1, 2):
                d = (k, 0) if axis == 0 else (0, k)
                c = [x + d[0] * w / 8, y + d[1] * h / 8, w, h]
                _, r = moved_to(c, look(model, img, c)[1])
                trial[d] = r
        dx = min((-2, -1, 1, 2), key=lambda k: trial[(k, 0)])
        dy = min((-2, -1, 1, 2), key=lambda k: trial[(0, k)])
        options = [(trial[(dx, 0)], (dx, 0)), (trial[(0, dy)], (0, dy))]
        if trial[(dx, 0)] < 0.25 and trial[(0, dy)] < 0.25:
            c = [x + dx * w / 8, y + dy * h / 8, w, h]
            options.append((moved_to(c, look(model, img, c)[1])[1], (dx, dy)))
        r, d = min(options)
        if r < 0.25:
            c = [x + d[0] * w / 8, y + d[1] * h / 8, w, h]
            p2, f2, m2, r2 = settle(model, img, c, rounds)
            sure, sure2 = float(probs.max(-1).values.mean()), float(p2.max(-1).values.mean())
            if r2 < resid - 0.02 or (r2 <= resid + 0.05 and sure2 > sure + 0.01):
                probs, final, moved = p2, f2, abs(d[0]) + abs(d[1]) + m2
    if tta:
        # Average a few looks at frames nudged by a fraction of a square.
        x, y, w, h = final
        d = w / 8 * tta
        for dx, dy in ((d, 0), (-d, 0), (0, d), (0, -d)):
            probs = probs + look(model, img, [x + dx, y + dy, w, h])[0]
        probs = probs / 5
    return probs.cpu().numpy(), final, moved


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt")
    ap.add_argument("out")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--no-grid", action="store_true")
    ap.add_argument("--lattice", action="store_true", help="when the grid head does not settle, try whole-square shifts")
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
            probs, rect, moved = run(model, img, [fx * W, fy * H, fw * W, fh * H], a.rounds, not a.no_grid, a.tta, a.lattice)
            idx = probs.argmax(-1)
            out.write(json.dumps({"book": r["book"], "id": r["id"], "labels": "".join(data.LABELS[k] for k in idx),
                                  "conf": [round(float(v), 4) for v in probs.max(-1)],
                                  "rect": [rect[0] / W, rect[1] / H, rect[2] / W, rect[3] / H], "moved": round(moved, 3)}) + "\n")


if __name__ == "__main__":
    main()
