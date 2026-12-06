"""Export a PieceNet checkpoint to ONNX for the engine.

    python tools/piece-model/export.py CKPT OUT.onnx
Input "board": 1 x 3 x 512 x 512 float, RGB 0..1 (the grid exactly).
Outputs "probs": 1 x 64 x 13 (softmax, image order) and "mask": 1 x 1 x 512 x 512
(piece probability per pixel).
"""
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(__file__))
from model import PieceNet


class Wrapped(torch.nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, board):
        logits, mask = self.net(board, with_mask=True)
        return logits.softmax(-1), torch.sigmoid(mask)


def main():
    ckpt, out = sys.argv[1:3]
    ck = torch.load(ckpt, map_location="cpu")
    net = PieceNet(ck.get("backbone", "resnet34d"), pretrained=False)
    net.load_state_dict(ck["model"])
    net.eval()
    model = Wrapped(net).eval()
    x = torch.rand(1, 3, 512, 512)
    with torch.no_grad():
        ref = model(x)
    torch.onnx.export(model, x, out, input_names=["board"], output_names=["probs", "mask"], opset_version=17, dynamo=False)
    import onnxruntime as ort
    sess = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
    got = sess.run(None, {"board": x.numpy()})
    print("max diff probs", float(np.abs(got[0] - ref[0].numpy()).max()), "mask", float(np.abs(got[1] - ref[1].numpy()).max()))
    print(f"{os.path.getsize(out) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
