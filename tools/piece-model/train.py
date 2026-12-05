"""Train PieceNet on synthetic boards plus real diagrams from the training books.

    python tools/piece-model/train.py --out RUN_DIR [--steps 20000] [--resume ckpt]
"""
import argparse
import json
import math
import os
import random
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import ConcatDataset, DataLoader, WeightedRandomSampler

sys.path.insert(0, os.path.dirname(__file__))
import data
from model import PieceNet

ROOT = "tmp/piece-data"


def dice_bce(logits, target, weight):
    """Silhouette loss on samples that have one (weight 1), averaged over them."""
    if weight.sum() == 0:
        return logits.sum() * 0
    sel = weight > 0
    lo, t = logits[sel], target[sel]
    bce = F.binary_cross_entropy_with_logits(lo, t)
    p = torch.sigmoid(lo)
    inter = (p * t).sum((1, 2, 3))
    dice = 1 - (2 * inter + 1) / (p.sum((1, 2, 3)) + t.sum((1, 2, 3)) + 1)
    return bce + dice.mean()


class Mapped(torch.utils.data.Dataset):
    """Sampler indices onto the synthetic window and the real boards."""

    def __init__(self, inner, index_map):
        self.inner = inner
        self.index_map = index_map

    def __len__(self):
        return len(self.index_map)

    def __getitem__(self, i):
        return self.inner[int(self.index_map[i])]


def evaluate(model, loader, device):
    model.eval()
    squares = wrong = boards = bad = 0
    iou_num = iou_den = 0.0
    with torch.no_grad():
        for x, y, m, w, has_mask in loader:
            x, y = x.to(device).float() / 255, y.to(device)
            m = m.float() / 255
            with torch.autocast("cuda", dtype=torch.bfloat16):
                logits, mask = model(x, with_mask=bool(has_mask.sum()))
            pred = logits.float().argmax(-1)
            err = (pred != y).sum(1)
            squares += y.numel()
            wrong += err.sum().item()
            boards += len(y)
            bad += (err > 0).sum().item()
            if mask is not None:
                p = (mask.float() > 0).cpu()
                t = m > 0.5
                iou_num += (p & t).sum().item()
                iou_den += (p | t).sum().item()
    model.train()
    return {"square_err": wrong / max(squares, 1), "board_err": bad / max(boards, 1), "boards": boards, "mask_iou": iou_num / iou_den if iou_den else None}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--steps", type=int, default=20000)
    ap.add_argument("--batch", type=int, default=12)
    ap.add_argument("--lr", type=float, default=4e-4)
    ap.add_argument("--workers", type=int, default=10)
    ap.add_argument("--real", type=float, default=0.5, help="share of real boards in each batch")
    ap.add_argument("--resume")
    ap.add_argument("--init", help="start from these weights (fresh optimiser)")
    ap.add_argument("--backbone", default="resnet34d")
    ap.add_argument("--no-pseudo", action="store_true")
    ap.add_argument("--cache", action="store_true", help="draw synthetic boards from the pre-rendered cache")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    torch.backends.cudnn.benchmark = True
    device = "cuda"

    labels_dir = f"{ROOT}/labels"
    books = [b for b in os.listdir(f"{ROOT}/real") if not data.held_out(b)]
    real = data.load_real(f"{ROOT}/real", labels_dir, books=set(books), pseudo=not args.no_pseudo)
    positions = [it[2] for it in real]
    print(f"real training boards: {len(real)} ({sum(it[3] > 1 for it in real)} hand-labelled) from {len(books)} books", flush=True)
    synth_ds = data.SynthCache(f"{ROOT}/synth") if args.cache else data.SynthBoards(f"{ROOT}/pack", 10**7, positions=positions)
    real_ds = data.RealBoards(real)
    both = ConcatDataset([synth_ds, real_ds])
    n_s = len(synth_ds)
    # Sample real boards at the requested share; within them, hand labels and smaller books get more weight.
    per_book = {}
    for it in real:
        per_book[it[4]] = per_book.get(it[4], 0) + 1
    rw = np.array([it[3] / math.sqrt(per_book[it[4]]) for it in real], np.float64)
    rw = rw / rw.sum() * args.real if len(real) else rw
    # Synthetic items are drawn from a window of indices (each index makes a fresh board).
    window = min(200000, len(synth_ds))
    weights = np.concatenate([np.full(window, (1 - args.real) / window), rw])
    index_map = np.concatenate([np.arange(window), n_s + np.arange(len(real))])
    sampler = WeightedRandomSampler(torch.from_numpy(weights), num_samples=args.steps * args.batch, replacement=True)

    loader = DataLoader(Mapped(both, index_map), batch_size=args.batch, sampler=sampler, num_workers=args.workers, persistent_workers=args.workers > 0, pin_memory=True, prefetch_factor=4 if args.workers else None, drop_last=True)

    val_sets = {}
    synth_val = data.SynthCache(f"{ROOT}/synth-val", train=False)
    val_sets["synth_unseen_sets"] = DataLoader(synth_val, batch_size=16, num_workers=4)
    held = [b for b in os.listdir(f"{ROOT}/real") if data.held_out(b)]
    held_items = data.load_real(f"{ROOT}/real", labels_dir, books=set(held), pseudo=False)
    if held_items:
        val_sets["holdout_hand"] = DataLoader(data.RealBoards(held_items, train=False), batch_size=16, num_workers=4)

    model = PieceNet(args.backbone).to(device)
    if args.init:
        model.load_state_dict(torch.load(args.init, map_location=device)["model"])
    enc = [p for n, p in model.named_parameters() if n.startswith("encoder.")]
    rest = [p for n, p in model.named_parameters() if not n.startswith("encoder.")]
    opt = torch.optim.AdamW([{"params": enc, "lr": args.lr * 0.5}, {"params": rest, "lr": args.lr}], weight_decay=0.02)
    base = [g["lr"] for g in opt.param_groups]
    start = 0
    if args.resume:
        ck = torch.load(args.resume, map_location=device)
        model.load_state_dict(ck["model"])
        opt.load_state_dict(ck["opt"])
        start = ck["step"]
    warm = 500
    log = open(os.path.join(args.out, "log.jsonl"), "a")
    t0 = time.time()
    model.train()
    step = start
    run = {"cls": 0.0, "mask": 0.0, "n": 0}
    for x, y, m, w, has_mask in loader:
        if step >= args.steps:
            break
        f = min(1, (step + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1, step / args.steps)))
        for g, b in zip(opt.param_groups, base):
            g["lr"] = b * max(f, 0.02)
        x, y, m, w, has_mask = (t.to(device, non_blocking=True) for t in (x, y, m, w, has_mask))
        x = x.float() / 255
        m = m.float() / 255
        with torch.autocast("cuda", dtype=torch.bfloat16):
            logits, mask = model(x)
        ce = F.cross_entropy(logits.float().reshape(-1, 13), y.reshape(-1), reduction="none", label_smoothing=0.03).view(-1, 64).mean(1)
        cls = (ce * w).sum() / w.sum()
        ml = dice_bce(mask.float(), m, has_mask)
        loss = cls + 0.5 * ml
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
        opt.step()
        step += 1
        run["cls"] += cls.item()
        run["mask"] += ml.item()
        run["n"] += 1
        if step % 100 == 0:
            rec = {"step": step, "cls": run["cls"] / run["n"], "mask": run["mask"] / run["n"], "lr": opt.param_groups[1]["lr"], "sec": round(time.time() - t0)}
            run = {"cls": 0.0, "mask": 0.0, "n": 0}
            if step % 1000 == 0 or step == args.steps:
                for name, vl in val_sets.items():
                    rec[name] = evaluate(model, vl, device)
                torch.save({"model": model.state_dict(), "opt": opt.state_dict(), "step": step, "backbone": args.backbone}, os.path.join(args.out, "last.pt"))
            print(json.dumps(rec), flush=True)
            log.write(json.dumps(rec) + "\n")
            log.flush()
    torch.save({"model": model.state_dict(), "step": step, "backbone": args.backbone}, os.path.join(args.out, "final.pt"))


if __name__ == "__main__":
    main()
