"""Rebuild public PNG icons from leaf.svg using existing Python dependencies."""
from pathlib import Path

import pymupdf
from PIL import Image

PUBLIC = Path(__file__).resolve().parents[1] / "public"
with pymupdf.open(PUBLIC / "leaf.svg") as svg:
    pix = svg[0].get_pixmap(matrix=pymupdf.Matrix(16, 16), alpha=True)
    leaf = Image.frombytes("RGBA", (pix.width, pix.height), pix.samples)
for size, name in [(192, "icon-192.png"), (512, "icon-512.png"), (180, "apple-touch-icon.png")]:
    image = Image.new("RGB", (size, size), "#285e60")
    resized = leaf.resize((size, size), Image.Resampling.LANCZOS)
    image.paste(resized, mask=resized.getchannel("A"))
    image.save(PUBLIC / name, optimize=True)
# All of the original mark fits inside the central 80%-diameter safe circle.
image = Image.new("RGB", (512, 512), "#285e60")
resized = leaf.resize((288, 288), Image.Resampling.LANCZOS)
image.paste(resized, (112, 112), resized.getchannel("A"))
image.save(PUBLIC / "icon-maskable-512.png", optimize=True)
