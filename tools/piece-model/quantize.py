"""Build the app's INT8 PieceNet from the full model and synthetic training cache."""

import argparse
from pathlib import Path

import numpy as np
import onnx
from onnxruntime.quantization import (
    CalibrationDataReader,
    QuantFormat,
    QuantType,
    quantize_static,
)
from PIL import Image


class Boards(CalibrationDataReader):
    def __init__(self, images):
        self.images = iter(images)

    def get_next(self):
        path = next(self.images, None)
        if path is None:
            return None
        with Image.open(path) as image:
            board = np.asarray(image.convert("RGB").resize((512, 512)), dtype=np.float32)
        return {"board": board.transpose(2, 0, 1)[None] / 255.0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--synthetic", type=Path, default=Path("tmp/piece-data/synth"),
        help="Training cache produced by gen_cache.py. Use the cache with stars and triangles.",
    )
    args = parser.parse_args()
    ids = np.random.default_rng(42).integers(160000, 195000, 36)
    images = [args.synthetic / f"{index}.jpg" for index in ids]
    images = [path for path in images if path.is_file()]
    if len(images) < 8:
        parser.error("The synthetic training cache must contain at least eight sampled boards.")
    if args.source.resolve() == args.output.resolve():
        parser.error("Choose a separate output path for the compact model.")

    model = onnx.load(args.source)
    initializers = {tensor.name: tensor for tensor in model.graph.initializer}
    operations = ["Conv", "MatMul", "Gemm"]
    layers = [
        node.name for node in model.graph.node
        if node.op_type in operations and len(node.input) > 1
        and node.input[1] in initializers and np.prod(initializers[node.input[1]].dims) > 1024
    ]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    quantize_static(
        args.source, args.output, Boards(images),
        quant_format=QuantFormat.QDQ,
        activation_type=QuantType.QInt8,
        weight_type=QuantType.QInt8,
        per_channel=True,
        op_types_to_quantize=operations,
        nodes_to_quantize=layers,
        extra_options={"ActivationSymmetric": True, "WeightSymmetric": True},
    )
    onnx.checker.check_model(str(args.output))
    print(f"{len(images)} calibration boards; {args.output.stat().st_size:,} bytes")
    print("Calibration IDs:", ", ".join(path.stem for path in images))


if __name__ == "__main__":
    main()
