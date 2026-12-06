"""Zoom on squares of harvested boards: python zoomsq.py OUT.png BOOKPREFIX:ID:sq,sq ..."""
import json, os, random, sys
import cv2, numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import data
out, *specs = sys.argv[1:]
tiles = []
for spec in specs:
    pre, bid, sqs = spec.split(":")
    book = next(b for b in sorted(os.listdir("tmp/piece-data/real")) if b.startswith(pre))
    rec = next(r for r in (json.loads(l) for l in open(f"tmp/piece-data/real/{book}/boards.jsonl") if l.strip()) if r["id"] == bid)
    img, rect = data.board_crop(f"tmp/piece-data/real/{book}/{bid}.png", rec["inner"])
    crop, _ = data.jitter_crop(img, rect, random.Random(0), 0, 0, out=1024)
    big = np.pad(crop, ((64, 64), (64, 64), (0, 0)), constant_values=255)
    for sq in sqs.split(","):
        f = "abcdefgh".index(sq[0]); r = 8 - int(sq[1])
        t = cv2.resize(np.ascontiguousarray(big[r * 128:r * 128 + 256, f * 128:f * 128 + 256]), (256, 256))
        cv2.rectangle(t, (64, 64), (192, 192), (0, 170, 255), 1)
        t = np.pad(t, ((22, 0), (0, 4), (0, 0)), constant_values=255)
        cv2.putText(t, f"{book[:12]} {bid} {sq}", (2, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 0, 0), 1)
        tiles.append(t)
cols = min(4, len(tiles))
while len(tiles) % cols: tiles.append(np.full_like(tiles[0], 255))
cv2.imwrite(out, cv2.cvtColor(np.concatenate([np.concatenate(tiles[i:i + cols], 1) for i in range(0, len(tiles), cols)], 0), cv2.COLOR_RGB2BGR))
