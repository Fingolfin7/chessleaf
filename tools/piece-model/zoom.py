"""Zoom into squares of review-sheet boards: python zoom.py NAME OUT.png 3.0:g8,b7 1.0:f8 ...
Prints the proposal label for each square."""
import json, sys, os, random, cv2, numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import data
name, out, *specs = sys.argv[1:]
man = {m["sheet"]: m for m in (json.loads(l) for l in open(f"tmp/piece-data/review/{name}/manifest.jsonl"))}
tiles = []
for spec in specs:
    key, sqs = spec.split(":")
    m = man[key]
    rec = next(json.loads(l) for l in open(f"tmp/piece-data/real/{m['book']}/boards.jsonl") if l.strip() and json.loads(l)["id"] == m["id"])
    img, rect = data.board_crop(f"tmp/piece-data/real/{m['book']}/{m['id']}.png", rec["inner"])
    crop, _ = data.jitter_crop(img, rect, random.Random(0), 0, 0, out=1024)
    for sq in sqs.split(","):
        f = "abcdefgh".index(sq[0]); r = 8 - int(sq[1])
        t = crop[max(0, r * 128 - 16):r * 128 + 144, max(0, f * 128 - 16):f * 128 + 144]
        t = cv2.resize(np.ascontiguousarray(t), (240, 240))
        t = np.pad(t, ((22, 0), (0, 4), (0, 0)), constant_values=255)
        cv2.putText(t, f"{key} {sq} {m['labels'][r*8+f]}", (2, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (200, 0, 0), 1)
        tiles.append(t)
        print(key, sq, m["labels"][r * 8 + f])
cols = min(5, len(tiles))
while len(tiles) % cols: tiles.append(np.full_like(tiles[0], 255))
cv2.imwrite(out, cv2.cvtColor(np.concatenate([np.concatenate(tiles[i:i+cols], 1) for i in range(0, len(tiles), cols)], 0), cv2.COLOR_RGB2BGR))
