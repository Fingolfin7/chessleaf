"""Cut-outs on real held-out books, engine against model, side by side.

  prep:  python cut_real.py prep [--per-book 4]
         writes tmp/piece-data/cut/real-grid/<key>.png (512x512, exactly the
         squares) and cut/real-list.jsonl for cutouts.ts, from hand-labelled
         held-out boards.
  then:  npx tsx tools/piece-model/cutouts.ts tmp/piece-data/cut/real-list.jsonl tmp/piece-data/cut/real-engine
  show:  python cut_real.py show CKPT
         writes cut/real-sheets/NNN.png: per piece square, the square, the
         engine's cut-out and the model's, each composited on mid grey.
"""
import json
import os
import random
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import data

ROOT = "tmp/piece-data"
CUT = f"{ROOT}/cut"
S = 64


def prep(per_book):
    os.makedirs(f"{CUT}/real-grid", exist_ok=True)
    rng = random.Random(1)
    out = []
    for f in sorted(os.listdir(f"{ROOT}/labels")):
        book = f[:-5]
        if not data.held_out(book):
            continue
        labels = {k: v for k, v in json.load(open(f"{ROOT}/labels/{f}")).items() if v != "skip"}
        recs = {r["id"]: r for r in (json.loads(l) for l in open(f"{ROOT}/real/{book}/boards.jsonl") if l.strip())}
        ids = sorted(labels)
        rng.shuffle(ids)
        for bid in ids[:per_book]:
            img, rect = data.board_crop(f"{ROOT}/real/{book}/{bid}.png", recs[bid]["inner"])
            crop, _ = data.jitter_crop(img, rect, random.Random(0), 0, 0, out=S * 8)
            key = f"{book[:30]}__{bid}"
            path = f"{CUT}/real-grid/{key}.png"
            cv2.imwrite(path, cv2.cvtColor(crop, cv2.COLOR_RGB2BGR))
            out.append({"key": key, "image": path, "labels": labels[bid]})
    with open(f"{CUT}/real-list.jsonl", "w") as fh:
        for o in out:
            fh.write(json.dumps(o) + "\n")
    print(len(out), "boards")


def show(ckpt):
    import torch
    from cut_score import model_masks
    items = [json.loads(l) for l in open(f"{CUT}/real-list.jsonl")]
    masks = model_masks(ckpt, [it["image"] for it in items])
    os.makedirs(f"{CUT}/real-sheets", exist_ok=True)
    Z = 96

    def comp(tile, alpha):
        a = cv2.resize(alpha, (Z, Z)).astype(np.float32)[..., None] / 255
        t = cv2.resize(tile, (Z, Z)).astype(np.float32)
        return (t * a + 128 * (1 - a)).astype(np.uint8)

    rows = []
    for it, m in zip(items, masks):
        img = cv2.cvtColor(cv2.imread(it["image"]), cv2.COLOR_BGR2RGB)
        eng = cv2.imread(f"{CUT}/real-engine/{it['key']}.png", 0)
        for i, lab in enumerate(it["labels"]):
            if lab == "1":
                continue
            r, c = divmod(i, 8)
            sl = (slice(r * S, (r + 1) * S), slice(c * S, (c + 1) * S))
            tile = img[sl]
            trio = np.concatenate([cv2.resize(tile, (Z, Z)), comp(tile, eng[sl]), comp(tile, m[sl])], 1)
            rows.append(np.pad(trio, ((2, 2), (2, 8), (0, 0)), constant_values=255))
    per = 24  # 4 columns of trios x 6 rows
    for k in range(0, len(rows), per):
        g = rows[k:k + per]
        while len(g) % 4:
            g.append(np.full_like(rows[0], 255))
        sheet = np.concatenate([np.concatenate(g[i:i + 4], 1) for i in range(0, len(g), 4)], 0)
        cv2.imwrite(f"{CUT}/real-sheets/{k // per:03d}.png", cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR))
    print(len(rows), "piece squares,", (len(rows) + per - 1) // per, "sheets")


if __name__ == "__main__":
    if sys.argv[1] == "prep":
        prep(int(sys.argv[sys.argv.index("--per-book") + 1]) if "--per-book" in sys.argv else 4)
    else:
        show(sys.argv[2])
