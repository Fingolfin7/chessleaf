"""Training data: synthetic boards and harvested real diagrams.

Real boards come from tools/piece-model/harvest.ts. Their labels are, in order
of trust: a hand label (LABELS_DIR/<book>.json, {"<id>": "<64 labels>"}),
otherwise the current engine's confident reading (a pseudo label, weighted
lower). Books named in the hold-out list never enter training.
"""
import json
import math
import os
import random
import time

import cv2

cv2.setNumThreads(1)
import numpy as np
import torch
from torch.utils.data import Dataset

import synth

LABELS = synth.LABELS
INDEX = {c: i for i, c in enumerate(LABELS)}
SIZE = 512

# Whole books kept out of training, for testing on art the model has never seen.
HOLDOUT = [
    "the-colle-move-by-move",
    "smirnov-i-top-25",
    "master-chess-how-to",
    "averbakh-yuri",
    "batsford-chess-openings",
    "1001-brilliant-chess-sacrifices",
    "chess-middlegames-essential-knowledge",
    "jeremy-silman-how-to-reassess",
    "korchnoi-move-by-move",
    "100-endgames-you-must-know",
    "jesus-delavilla-100-endgames",
    "brennan-carson-tactics-time",
    "blindfold-chess",
    "comprehensive-chess-endings-rook",
    "desert-island-chess-puzzle",
    "1-my-system-nimzowitsch",
    "nimzowitsch-my-system",
    "understanding-chess-middlegames-john-nunn",
    "mastering-endgame-strategy",
]


def held_out(book):
    return any(book.startswith(prefix[:40]) for prefix in HOLDOUT)


# Synthetic piece sets kept out, to measure silhouettes on unseen art.
HOLDOUT_SETS = ["font-motif", "font-mark", "svg-cardinal", "svg-staunty", "svg-maestro", "font-kingdom"]


def labels_tensor(labels):
    return torch.tensor([INDEX[c] for c in labels], dtype=torch.long)


def jitter_crop(img, rect, rng, amount=0.07, scale=0.02, out=SIZE, interp=None):
    """Crop the grid rect with the kind of error a board finder makes, resized to out x out."""
    x, y, w, h = rect
    sq = w / 8
    dx, dy = rng.uniform(-amount, amount) * sq, rng.uniform(-amount, amount) * sq
    sw, sh = w * (1 + rng.uniform(-scale, scale)), h * (1 + rng.uniform(-scale, scale))
    cx, cy = x + w / 2 + dx, y + h / 2 + dy
    src = np.float32([[cx - sw / 2, cy - sh / 2], [cx + sw / 2, cy - sh / 2], [cx - sw / 2, cy + sh / 2]])
    dst = np.float32([[0, 0], [out, 0], [0, out]])
    m = cv2.getAffineTransform(src, dst)
    if interp is None:
        interp = cv2.INTER_AREA if sw > out else cv2.INTER_LINEAR
    return cv2.warpAffine(img, m, (out, out), flags=interp, borderMode=cv2.BORDER_REPLICATE), m


def photometric(rng, img):
    if rng.random() < 0.25:
        img = np.repeat(cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)[..., None], 3, axis=2)
    if rng.random() < 0.2:
        img = cv2.GaussianBlur(img, (0, 0), rng.uniform(0.3, 1.2))
    if rng.random() < 0.2:
        ok, enc = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, rng.randint(30, 90)])
        img = cv2.imdecode(enc, cv2.IMREAD_UNCHANGED)
    if rng.random() < 0.3:
        a, b = rng.uniform(0.8, 1.15), rng.uniform(-20, 20)
        img = np.clip(img.astype(np.float32) * a + b, 0, 255).astype(np.uint8)
    if rng.random() < 0.15:
        # Lower resolution than the sharp render: the page-render path.
        f = rng.uniform(0.3, 0.7)
        small = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
        img = cv2.resize(small, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_LINEAR)
    return img


def to_tensor(img):
    """uint8 CHW; the trainer scales to 0..1 on the GPU."""
    return torch.from_numpy(np.ascontiguousarray(img)).permute(2, 0, 1).contiguous()


class SynthBoards(Dataset):
    def __init__(self, pack, length, positions=None, holdout=False, seed=0):
        sets = synth.load_sets(pack)
        keep = [s for s in sets if (s.name in HOLDOUT_SETS) == holdout]
        self.sets = keep
        self.length = length
        self.positions = positions
        self.seed = seed
        self.fixed = holdout

    def __len__(self):
        return self.length

    def __getitem__(self, i):
        rng = random.Random(i + self.seed * 1_000_003 if self.fixed else None)
        img, labels, sil, rect, _ = synth.make_board(rng, self.sets, self.positions)
        crop, m = jitter_crop(img, rect, rng)
        mask = cv2.warpAffine(sil, m, (SIZE, SIZE), flags=cv2.INTER_LINEAR)
        return to_tensor(crop), labels_tensor(labels), torch.from_numpy(np.clip(mask * 255, 0, 255).astype(np.uint8))[None], torch.tensor(1.0), torch.tensor(1.0)


def load_real(root, labels_dir, books=None, pseudo=True, min_mean=0.9):
    """[(png path, inner fraction rect, labels, weight, book, id)] for real boards."""
    items = []
    for book in sorted(os.listdir(root)):
        if books is not None and book not in books:
            continue
        path = os.path.join(root, book, "boards.jsonl")
        if not os.path.exists(path):
            continue
        hand = {}
        hpath = os.path.join(labels_dir, book + ".json")
        if os.path.exists(hpath):
            hand = json.load(open(hpath))
        for line in open(path):
            if not line.strip():
                continue
            r = json.loads(line)
            if r["id"] in hand:
                lab = hand[r["id"]]
                if lab in ("skip", None):
                    continue
                items.append((os.path.join(root, book, r["id"] + ".png"), r["inner"], lab, 3.0, book, r["id"]))
                continue
            if not pseudo:
                continue
            f = r.get("final")
            if not f or f["unread"] or f["review"] or f["mean"] < min_mean:
                continue
            items.append((os.path.join(root, book, r["id"] + ".png"), r["inner"], f["labels"], 0.5, book, r["id"]))
    return items


def board_crop(path, inner):
    img = cv2.cvtColor(cv2.imread(path, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
    h, w = img.shape[:2]
    fx, fy, fw, fh = inner
    return img, (fx * w, fy * h, fw * w, fh * h)


class RealBoards(Dataset):
    def __init__(self, items, train=True):
        self.items = items
        self.train = train

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        path, inner, labels, weight, _, _ = self.items[i]
        img, rect = board_crop(path, inner)
        rng = random.Random() if self.train else random.Random(i)
        if self.train:
            crop, _ = jitter_crop(img, rect, rng)
            crop = photometric(rng, crop)
        else:
            crop, _ = jitter_crop(img, rect, rng, amount=0, scale=0)
        out = (to_tensor(crop), labels_tensor(labels), torch.zeros(1, SIZE, SIZE, dtype=torch.uint8), torch.tensor(float(weight)), torch.tensor(0.0))
        if getattr(self, "grid", False):
            out += (torch.tensor([0.0, 0.0, 1.0, 1.0]),)
        return out


class SynthCache(Dataset):
    """Boards pre-rendered by gen_cache.py, cropped with fresh jitter each time."""

    # Boards from this number on were drawn with non-piece marks and reshaped
    # sets; in training, half the draws come from them while there are any.
    FRESH = 100000

    def __init__(self, folder, train=True):
        self.folder = folder
        self.train = train
        self.scan()

    def scan(self):
        self.ids = sorted(int(f[:-5]) for f in os.listdir(self.folder) if f.endswith(".json"))
        self.fresh = [n for n in self.ids if n >= self.FRESH]
        self.scanned = time.time()

    def __len__(self):
        return len(self.ids)

    def __getitem__(self, i):
        for attempt in range(5):
            try:
                return self._get(i if attempt == 0 else random.randrange(len(self.ids)))
            except Exception:
                if not self.train or attempt == 4:
                    raise

    def _get(self, i):
        n = self.ids[i]
        if self.train:
            # The cache may still be growing: look again now and then, and draw at random.
            if time.time() - self.scanned > 600:
                self.scan()
            pool = self.fresh if self.fresh and random.random() < 0.5 else self.ids
            n = random.choice(pool)
        meta = json.load(open(f"{self.folder}/{n}.json"))
        img = cv2.cvtColor(cv2.imread(f"{self.folder}/{n}.jpg", cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
        sil = cv2.imread(f"{self.folder}/{n}.mask.png", cv2.IMREAD_GRAYSCALE).astype(np.float32) / 255
        rng = random.Random() if self.train else random.Random(n)
        grid = getattr(self, "grid", False)
        # For the grid head: some crops as far off as a poor board finder's
        # (their squares no longer line up, so they teach the grid alone).
        big = grid and rng.random() < (0.3 if self.train else 0.5)
        if big:
            amount, scale = (rng.uniform(0.15, 0.6), rng.uniform(0.03, 0.12)) if rng.random() < 0.5 else (rng.uniform(0.6, 2.6), rng.uniform(0.03, 0.3))
        else:
            amount, scale = (0.07, 0.02) if self.train else (0.03, 0.01)
        crop, m = jitter_crop(img, meta["rect"], rng, amount=amount, scale=scale)
        mask = cv2.warpAffine(sil, m, (SIZE, SIZE), flags=cv2.INTER_LINEAR)
        if self.train and rng.random() < 0.5:
            crop = photometric(rng, crop)
        out = (to_tensor(crop), labels_tensor(meta["labels"]), torch.from_numpy(np.clip(mask * 255, 0, 255).astype(np.uint8))[None], torch.tensor(0.0 if big else 1.0), torch.tensor(1.0))
        if grid:
            out += (torch.from_numpy(grid_target(meta["rect"], m)),)
        return out


def grid_target(rect, m):
    """Where the true grid lies in the crop: x0, y0, x1, y1 as fractions of the crop."""
    x, y, w, h = rect
    pts = np.array([[x, y, 1], [x + w, y + h, 1]], np.float64) @ np.asarray(m, np.float64).T
    return (pts.reshape(-1) / SIZE).astype(np.float32)
