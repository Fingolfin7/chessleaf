"""Export a PieceNet checkpoint to ONNX for the engine.

    python tools/piece-model/export.py CKPT OUT.onnx
Input "board": 1 x 3 x 512 x 512 float, RGB 0..1 (the grid as framed).
Outputs "probs": 1 x 64 x 13 (softmax, image order), "box": 1 x 4 (where the
true grid lies in the input: x0, y0, x1, y1 as fractions), and with --mask
"mask": 1 x 1 x 512 x 512 (piece probability per pixel).
"""
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(__file__))
from model import PieceNet


class Wrapped(torch.nn.Module):
    def __init__(self, net, mask):
        super().__init__()
        self.net = net
        self.mask = mask

    def forward(self, board):
        logits, mask, box = self.net(board, with_mask=self.mask, with_grid=True)
        if self.mask:
            return logits.softmax(-1), box, torch.sigmoid(mask)
        return logits.softmax(-1), box


def main():
    ckpt, out = sys.argv[1:3]
    ck = torch.load(ckpt, map_location="cpu")
    net = PieceNet(ck.get("backbone", "resnet34d"), pretrained=False)
    net.load_state_dict(ck["model"])
    net.eval()
    with_mask = "--mask" in sys.argv
    model = Wrapped(net, with_mask).eval()
    x = torch.rand(1, 3, 512, 512)
    with torch.no_grad():
        ref = model(x)
    torch.onnx.export(model, x, out, input_names=["board"], output_names=["probs", "box"] + (["mask"] if with_mask else []), opset_version=17, dynamo=False)
    import onnxruntime as ort
    sess = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
    got = sess.run(None, {"board": x.numpy()})
    print("max diffs", [float(np.abs(g - r.numpy()).max()) for g, r in zip(got, ref)])
    print(f"{os.path.getsize(out) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
