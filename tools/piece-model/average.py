"""Average the weights of several checkpoints from the same run (stochastic
weight averaging). Late checkpoints of one run sit in the same basin, so their
mean often reads better than any one of them.

    python tools/piece-model/average.py OUT.pt CKPT [CKPT ...]
Batch-norm running statistics are averaged too; integer buffers come from the
last checkpoint.
"""
import sys

import torch


def main():
    out, *paths = sys.argv[1:]
    states = [torch.load(p, map_location="cpu", weights_only=False) for p in paths]
    first = states[-1]
    merged = {}
    for key, value in first["model"].items():
        if value.is_floating_point():
            merged[key] = sum(s["model"][key].float() for s in states) / len(states)
            merged[key] = merged[key].to(value.dtype)
        else:
            merged[key] = value
    torch.save({"model": merged, "step": first.get("step"), "backbone": first.get("backbone"), "averaged": paths}, out)
    print(f"averaged {len(paths)} checkpoints into {out}")


if __name__ == "__main__":
    main()
