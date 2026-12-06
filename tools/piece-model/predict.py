"""Run a PieceNet checkpoint over harvested real boards.

    python tools/piece-model/predict.py CKPT OUT.jsonl [--books a,b] [--holdout] [--tta]
Each line: {book, id, labels, conf (64 floats)}.
"""
import argparse
import json
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(__file__))
import data
from model import PieceNet


def load(ckpt, device="cuda"):
    ck = torch.load(ckpt, map_location=device)
    model = PieceNet(ck.get("backbone", "resnet34d"), pretrained=False).to(device)
    missing, unexpected = model.load_state_dict(ck["model"], strict=False)
    # Checkpoints from before the grid head lack only that.
    assert not unexpected and all(k.startswith("grid") for k in missing), (missing, unexpected)
    model.eval()
    return model


@torch.no_grad()
def probs(model, x, tta=False):
    with torch.autocast("cuda", dtype=torch.bfloat16):
        logits, _ = model(x, with_mask=False)
    p = logits.float().softmax(-1)
    if tta:
        # Small shifts of the crop, averaged.
        for dx, dy in ((4, 0), (-4, 0), (0, 4), (0, -4)):
            xs = torch.roll(x, shifts=(dy, dx), dims=(2, 3))
            with torch.autocast("cuda", dtype=torch.bfloat16):
                lo, _ = model(xs, with_mask=False)
            p = p + lo.float().softmax(-1)
        p = p / 5
    return p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt")
    ap.add_argument("out")
    ap.add_argument("--books")
    ap.add_argument("--holdout", action="store_true")
    ap.add_argument("--tta", action="store_true")
    a = ap.parse_args()
    root = "tmp/piece-data/real"
    books = sorted(os.listdir(root))
    if a.books:
        want = a.books.split(",")
        books = [b for b in books if any(b.startswith(w) for w in want)]
    if a.holdout:
        books = [b for b in books if data.held_out(b)]
    model = load(a.ckpt)
    with open(a.out, "w") as out:
        for book in books:
            path = os.path.join(root, book, "boards.jsonl")
            if not os.path.exists(path):
                continue
            recs = [json.loads(l) for l in open(path) if l.strip()]
            for i in range(0, len(recs), 16):
                chunk = recs[i:i + 16]
                ds = data.RealBoards([(os.path.join(root, book, r["id"] + ".png"), r["inner"], "1" * 64, 1, book, r["id"]) for r in chunk], train=False)
                x = torch.stack([ds[j][0] for j in range(len(chunk))]).cuda().float() / 255
                p = probs(model, x, a.tta).cpu().numpy()
                for r, pr in zip(chunk, p):
                    idx = pr.argmax(-1)
                    out.write(json.dumps({"book": book, "id": r["id"], "labels": "".join(data.LABELS[k] for k in idx), "conf": [round(float(v), 4) for v in pr.max(-1)]}) + "\n")


if __name__ == "__main__":
    main()
