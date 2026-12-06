"""Build the piece-art pack the synthetic board generator draws from.

Sources (downloaded to ASSETS, never committed):
  fonts/          classic chess diagram fonts (Marroquin/Bentzen layouts)
  lichess-png/    Lichess piece sets rendered from SVG at 256px

Output, PACK/<set>/:
  <wK..bP>.png    RGBA: the piece over white inside its filled silhouette
  dark/<key>.png  (fonts with dark-square glyphs) the whole printed square,
                  grayscale, and dark/<key>.mask.png the piece's silhouette in
                  that same frame; dark/empty.png the empty dark square.

    python tools/piece-model/assets.py ASSETS PACK
"""
import json
import os
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

KEYS = ["wK", "wQ", "wR", "wB", "wN", "wP", "bK", "bQ", "bR", "bB", "bN", "bP"]
ORDER = "KQRBNP"

# Characters for K Q R B N P in each layout: (white light, black light, white dark, black dark).
MARROQUIN = ("kqrbnp", "lwtvmo", "KQRBNP", "LWTVMO")
ALPHA = ("kqrbhp", "lwtnjo", "KQRBHP", "LWTNJO")
OPEN = ("KQRBNP", "LWTVMO", "kqrbnp", "lwtvmo")
FONTS = {
    "ChessMillennia-D.otf": MARROQUIN,
    "case.ttf": MARROQUIN,
    "chess7.ttf": MARROQUIN,
    "kingdom.ttf": MARROQUIN,
    "leipzig.ttf": MARROQUIN,
    "lucefont.ttf": MARROQUIN,
    "mark.ttf": MARROQUIN,
    "marroquin.ttf": MARROQUIN,
    "maya.ttf": MARROQUIN,
    "merida.ttf": MARROQUIN,
    "motif.ttf": MARROQUIN,
    "usual.ttf": MARROQUIN,
    "aventurer.ttf": MARROQUIN,
    "OpenChessFontFairy.ttf": MARROQUIN,
    "OpenChessFont.ttf": OPEN,
    "alpha.ttf": ALPHA,
    "berlin.ttf": ALPHA,
    "cheq.ttf": ALPHA,
    "ChessPiece.otf": ALPHA,
    "hastings.ttf": ("KQRBNP", "kqrbnp", None, None),
    "TravellerStandard.otf": ("KQRBNP", "kqrbnp", None, None),
    "std.ttf": ("KQRBNP", "kqrbnp", None, None),
    "millendk.ttf": MARROQUIN,
    "chsplain.ttf": ("kqrbnp", "ltsamo", None, None),
    "alpha2.ttf": ("nmljki", "NMLJKI", None, None),
}
SIZE = 256


def render(font, ch):
    """The glyph as ink (0..255, 255 = black) on a large canvas, and the canvas origin."""
    canvas = Image.new("L", (SIZE * 2, SIZE * 2), 0)
    ImageDraw.Draw(canvas).text((SIZE // 2, SIZE // 2), ch, fill=255, font=font)
    return np.array(canvas)


def silhouette(ink, closing=0):
    """Everything the outline encloses: fill whatever the outside cannot reach."""
    solid = (ink > 96).astype(np.uint8)
    if closing:
        solid = cv2.morphologyEx(solid, cv2.MORPH_CLOSE, np.ones((closing, closing), np.uint8))
    h, w = solid.shape
    flood = np.pad(solid, 1).copy()
    mask = np.zeros((h + 4, w + 4), np.uint8)
    cv2.floodFill(flood, mask, (0, 0), 2)
    inside = flood[1:-1, 1:-1] != 2
    return inside


def bbox(mask):
    ys, xs = np.nonzero(mask)
    if not len(xs):
        return None
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def piece_rgba(ink, filled):
    """RGBA: dark ink over white inside the silhouette, transparent outside."""
    box = bbox(filled)
    x0, y0, x1, y1 = box
    pad = 2
    x0, y0, x1, y1 = max(0, x0 - pad), max(0, y0 - pad), x1 + pad, y1 + pad
    gray = 255 - ink[y0:y1, x0:x1]
    alpha = (filled[y0:y1, x0:x1] * 255).astype(np.uint8)
    # Anti-aliased outer edge: keep partial ink coverage outside the filled area.
    alpha = np.maximum(alpha, ink[y0:y1, x0:x1])
    rgb = np.repeat(gray[..., None], 3, axis=2)
    return np.dstack([rgb, alpha])


def build_font(path, layout, out):
    font = ImageFont.truetype(path, SIZE)
    wl, bl, wd, bd = layout
    os.makedirs(out, exist_ok=True)
    masks = {}
    for side, chars in (("w", wl), ("b", bl)):
        for kind, ch in zip(ORDER, chars):
            ink = render(font, ch)
            filled = silhouette(ink)
            if bbox(filled) is None:
                return False
            # An outline left open would fill nothing: close small gaps and retry.
            if filled.sum() < (ink > 96).sum() * 1.05 and side == "w":
                filled = silhouette(ink, closing=5)
            masks[side + kind] = filled
            Image.fromarray(piece_rgba(ink, filled), "RGBA").save(os.path.join(out, side + kind + ".png"))
    if wd is None:
        return True
    empty = render(font, "+")
    cell = bbox(empty > 96)
    if cell is None:
        return True
    x0, y0, x1, y1 = cell
    dark = os.path.join(out, "dark")
    os.makedirs(dark, exist_ok=True)
    Image.fromarray(255 - empty[y0:y1, x0:x1]).save(os.path.join(dark, "empty.png"))
    for side, chars in (("w", wd), ("b", bd)):
        for kind, ch in zip(ORDER, chars):
            ink = render(font, ch)
            Image.fromarray(255 - ink[y0:y1, x0:x1]).save(os.path.join(dark, side + kind + ".png"))
            Image.fromarray((masks[side + kind][y0:y1, x0:x1] * 255).astype(np.uint8)).save(os.path.join(dark, side + kind + ".mask.png"))
    return True


def build_png(folder, out):
    if not all(os.path.exists(os.path.join(folder, key + ".png")) for key in KEYS):
        return False
    os.makedirs(out, exist_ok=True)
    for key in KEYS:
        image = np.array(Image.open(os.path.join(folder, key + ".png")).convert("RGBA"))
        alpha = image[..., 3]
        filled = silhouette(alpha)
        box = bbox(filled)
        if box is None:
            return False
        x0, y0, x1, y1 = box
        rgb = image[..., :3].astype(np.float32)
        a = alpha[..., None].astype(np.float32) / 255
        over_white = (rgb * a + 255 * (1 - a)).astype(np.uint8)
        full = np.maximum(alpha, (filled * 255).astype(np.uint8))
        Image.fromarray(np.dstack([over_white, full])[y0:y1, x0:x1], "RGBA").save(os.path.join(out, key + ".png"))
    return True


def main(assets, pack):
    made = []
    for name, layout in FONTS.items():
        path = os.path.join(assets, "fonts", name)
        if os.path.exists(path) and build_font(path, layout, os.path.join(pack, "font-" + os.path.splitext(name)[0].lower())):
            made.append("font-" + os.path.splitext(name)[0].lower())
    skip = {"pixel", "mono", "letter", "disguised", "shapes"}
    for name in sorted(os.listdir(os.path.join(assets, "lichess-png"))):
        if name in skip:
            continue
        if build_png(os.path.join(assets, "lichess-png", name), os.path.join(pack, "svg-" + name)):
            made.append("svg-" + name)
    with open(os.path.join(pack, "sets.json"), "w") as f:
        json.dump(made, f, indent=1)
    print(len(made), "sets")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
