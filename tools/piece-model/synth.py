"""Synthetic printed diagrams with exact labels and piece silhouettes.

Each board is drawn from a random piece set (diagram fonts or Lichess sets)
on randomly styled squares (plain, tinted, solid grey, hatched at any angle
and pitch, dotted, cross-hatched, or a font's own hatched glyphs), placed
the way books place them, and then printed badly: resampled from a coarse
resolution, blurred, binarised, ink spread or thinned, halftoned, JPEG'd,
yellowed and noised.

make_board(rng, sets, positions) -> (rgb uint8 HxWx3, labels str[64], mask float HxW)
The picture is exactly the 8x8 grid, at OUT pixels a side, before the
caller's own crop jitter.
"""
import json
import os
import random

import cv2

cv2.setNumThreads(1)
import numpy as np
from PIL import Image

LABELS = "1KQRBNPkqrbnp"
KEYS = {"K": "wK", "Q": "wQ", "R": "wR", "B": "wB", "N": "wN", "P": "wP", "k": "bK", "q": "bQ", "r": "bR", "b": "bB", "n": "bN", "p": "bP"}


class PieceSet:
    def __init__(self, folder):
        self.name = os.path.basename(folder)
        self.pieces = {}
        for label, key in KEYS.items():
            image = np.array(Image.open(os.path.join(folder, key + ".png")).convert("RGBA"))
            self.pieces[label] = image
        self.dark = None
        dark = os.path.join(folder, "dark")
        if os.path.isdir(dark):
            self.dark = {"empty": np.array(Image.open(os.path.join(dark, "empty.png")).convert("L"))}
            for label, key in KEYS.items():
                glyph = np.array(Image.open(os.path.join(dark, key + ".png")).convert("L"))
                mask = np.array(Image.open(os.path.join(dark, key + ".mask.png")).convert("L"))
                self.dark[label] = (glyph, mask)
        self.colourful = self.name.startswith("svg-") and self.name[4:] in {"anarcandy", "caliente", "cooke", "fantasy", "rhosgfx", "spatial", "governor", "dubrovny", "firi", "riohacha", "kiwen-suwi", "totoy", "papercut", "chessboart", "shahi-ivory-brown", "minimal-warmth"}


def load_sets(pack):
    names = json.load(open(os.path.join(pack, "sets.json")))
    return [PieceSet(os.path.join(pack, n)) for n in names]


# ---------- positions ----------

COUNTS = {"P": 8, "N": 2, "B": 2, "R": 2, "Q": 1}


def random_position(rng):
    """64 labels in image order (row 0 = top). Loosely game-like."""
    board = ["1"] * 64
    style = rng.random()
    free = list(range(64))
    rng.shuffle(free)

    def put(label, squares):
        for s in squares:
            if board[s] == "1":
                if label in "Pp" and (s < 8 or s >= 56) and rng.random() < 0.9:
                    continue
                board[s] = label
                return True
        return False

    if style < 0.04:
        return board  # an empty board
    kings = rng.random() < 0.97
    if kings:
        put("K", free)
        rng.shuffle(free)
        put("k", free)
    density = rng.choice([0.05, 0.15, 0.3, 0.5, 0.8, 1.0])
    for side in "wb":
        for kind, most in COUNTS.items():
            label = kind if side == "w" else kind.lower()
            n = sum(rng.random() < density for _ in range(most))
            if rng.random() < 0.02:
                n += rng.randint(1, 3)  # promotions, problem positions
            for _ in range(n):
                rng.shuffle(free)
                put(label, free)
    if style > 0.97:  # piece-heavy chaos for variety
        for _ in range(rng.randint(5, 20)):
            rng.shuffle(free)
            put(rng.choice(LABELS[1:]), free)
    return board


# ---------- squares ----------

def tint(rng, base):
    if rng.random() < 0.6:
        return np.array([base] * 3, np.float32)
    hue = np.array([rng.uniform(0.85, 1.0), rng.uniform(0.85, 1.0), rng.uniform(0.75, 1.0)], np.float32)
    rng_order = rng.sample(range(3), 3)
    return (base * hue[rng_order]).astype(np.float32)


def stripes(size, angle, pitch, width, phase):
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    t = np.deg2rad(angle)
    d = (xx * np.cos(t) + yy * np.sin(t) + phase) % pitch
    # Anti-aliased line of the given width.
    return np.clip(width / 2 + 0.5 - np.abs(d - pitch / 2), 0, 1)


class Style:
    """How one board's squares and pieces are printed."""

    def __init__(self, rng, sets, size):
        self.size = size
        fonts = [x for x in sets if x.name.startswith("font-")]
        self.set = rng.choice(fonts) if fonts and rng.random() < 0.6 else rng.choice(sets)
        self.light = tint(rng, rng.uniform(225, 255))
        kind = rng.random()
        use_font_dark = self.set.dark is not None and rng.random() < 0.55
        self.font_dark = use_font_dark
        self.dark_kind = "font" if use_font_dark else (
            "hatch" if kind < 0.45 else "solid" if kind < 0.72 else "cross" if kind < 0.78 else "dots" if kind < 0.86 else "colour" if kind < 0.96 else "same")
        self.dark_level = rng.uniform(90, 200)
        if self.dark_kind == "colour":
            self.dark_rgb = np.array([rng.uniform(60, 220) for _ in range(3)], np.float32)
            self.light = np.array([rng.uniform(200, 255) for _ in range(3)], np.float32)
        self.angle = rng.choice([45, 45, 45, 135, 135, 0, 90, rng.uniform(0, 180)])
        self.pitch = rng.uniform(0.045, 0.14) * size
        self.width = rng.uniform(0.25, 0.6) * self.pitch
        self.ink = rng.uniform(0, 70)
        self.continuous = rng.random() < 0.7  # hatching runs across squares in phase
        self.scale = rng.uniform(0.72, 1.0)
        self.valign = rng.choice(["centre", "centre", "bottom"])
        self.jitter = rng.uniform(0, 0.04) * size
        # On a dark square, a piece can clear the pattern, clear it with a halo, or let it show through.
        r = rng.random()
        self.on_dark = "clear" if r < 0.6 else "halo" if r < 0.8 else "through"
        self.halo = rng.randint(1, max(2, int(size * 0.05)))
        self.greyscale_pieces = (not self.set.colourful) or rng.random() < 0.3
        self.light_texture = rng.random() < 0.15
        # Reshape the set a little so that it is a new style: wider or narrower,
        # slanted, heavier or lighter lines. The same for every piece on the board.
        self.aspect = rng.uniform(0.8, 1.2) if rng.random() < 0.35 else 1.0
        self.shear = rng.uniform(-0.12, 0.12) if rng.random() < 0.12 else 0.0
        self.stroke = rng.choice([-3, -2, 2, 3, 4, 6]) if rng.random() < 0.3 else 0
        self._pieces = {}
        # Photographic squares: wood grain, marble, paper or fabric, with
        # streaks that can look like a piece's outline.
        self.texture = None
        if rng.random() < 0.1:
            self.dark_kind = "texture"
            self.font_dark = False
            self.texture = (self._texture(rng, size * 8, dark=False), self._texture(rng, size * 8, dark=True))

    @staticmethod
    def _texture(rng, S, dark):
        nprng = np.random.default_rng(rng.randint(0, 1 << 30))
        kind = rng.choice(["wood", "wood", "marble", "grain"])
        if kind == "wood":
            n = cv2.GaussianBlur(nprng.normal(0, 1, (S, S)).astype(np.float32), (0, 0), sigmaX=rng.uniform(0.5, 2), sigmaY=rng.uniform(8, 40))
            yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
            rings = np.sin((xx + n * rng.uniform(20, 60)) / rng.uniform(3, 12))
            t = 0.6 * rings + 0.8 * n / (n.std() + 1e-6)
            if rng.random() < 0.5:
                t = t.T
        elif kind == "marble":
            n = cv2.GaussianBlur(nprng.normal(0, 1, (S, S)).astype(np.float32), (0, 0), rng.uniform(6, 20))
            t = np.abs(np.sin(n / (n.std() + 1e-6) * rng.uniform(3, 8)))
            t = (t - t.mean()) * 2
        else:
            t = cv2.GaussianBlur(nprng.normal(0, 1, (S, S)).astype(np.float32), (0, 0), rng.uniform(0.8, 3))
            t = t / (t.std() + 1e-6)
        if dark:
            base = np.array([rng.uniform(120, 210), rng.uniform(70, 150), rng.uniform(30, 110)], np.float32)
            amp = rng.uniform(10, 35)
        else:
            base = np.array([rng.uniform(215, 250), rng.uniform(190, 235), rng.uniform(140, 210)], np.float32)
            amp = rng.uniform(5, 20)
        if rng.random() < 0.3:  # grey or blue-grey photographs
            base = np.full(3, base.mean(), np.float32) + np.array([rng.uniform(-15, 15) for _ in range(3)], np.float32)
        return np.clip(base + amp * t[..., None], 0, 255).astype(np.float32)

    def piece(self, label):
        """The set's RGBA piece, reshaped for this board."""
        if label in self._pieces:
            return self._pieces[label]
        p = self.set.pieces[label]
        if self.aspect != 1.0 or self.shear:
            h, w = p.shape[:2]
            extra = int(abs(self.shear) * h)
            m = np.float32([[self.aspect, self.shear, extra if self.shear < 0 else 0], [0, 1, 0]])
            p = cv2.warpAffine(p, m, (int(round(w * self.aspect)) + extra, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(255, 255, 255, 0))
        if self.stroke:
            k = np.ones((abs(self.stroke) * 2 + 1,) * 2, np.uint8)
            rgb, alpha = p[..., :3], p[..., 3]
            if self.stroke > 0:  # heavier ink: the dark lines grow, and so does the outline
                rgb = cv2.erode(np.where(alpha[..., None] > 0, rgb, 255).astype(np.uint8), k)
                alpha = cv2.dilate(alpha, k)
            else:
                rgb = cv2.dilate(rgb, k)
            p = np.dstack([rgb, alpha])
        self._pieces[label] = p
        return p

    def square(self, rng, r, c):
        """RGB float square, 0..255."""
        s = self.size
        dark = (r + c) % 2 == 1
        if self.texture is not None:
            return self.texture[int(dark)][r * s:(r + 1) * s, c * s:(c + 1) * s].copy()
        base = np.ones((s, s, 3), np.float32) * self.light
        if self.light_texture:
            base -= np.abs(cv2.GaussianBlur(np.random.default_rng(rng.randint(0, 1 << 30)).normal(0, 12, (s, s)).astype(np.float32), (0, 0), 3))[..., None]
        if not dark:
            return base
        k = self.dark_kind
        if k == "solid":
            return np.ones((s, s, 3), np.float32) * tint(rng, self.dark_level) if False else np.ones((s, s, 3), np.float32) * self.dark_level
        if k == "colour":
            return np.ones((s, s, 3), np.float32) * self.dark_rgb
        if k == "same":
            return base
        phase = (c * s * np.cos(np.deg2rad(self.angle)) + r * s * np.sin(np.deg2rad(self.angle))) if self.continuous else rng.uniform(0, self.pitch)
        if k == "hatch":
            line = stripes(s, self.angle, self.pitch, self.width, phase)
        elif k == "cross":
            line = np.maximum(stripes(s, self.angle, self.pitch, self.width, phase), stripes(s, self.angle + 90, self.pitch, self.width, phase))
        elif k == "dots":
            yy, xx = np.mgrid[0:s, 0:s].astype(np.float32)
            p = self.pitch
            d = np.hypot((xx + phase) % p - p / 2, (yy + phase) % p - p / 2)
            line = np.clip(self.width * 0.7 - d + 0.5, 0, 1)
        else:
            raise ValueError(k)
        ink = np.array([self.ink] * 3, np.float32)
        return base * (1 - line[..., None]) + ink * line[..., None]


def fit_piece(piece, size, scale, valign, rng, jitter):
    """Place an RGBA piece in a size x size square; return rgb, alpha (float 0..1), silhouette."""
    h, w = piece.shape[:2]
    target = size * scale * rng.uniform(0.96, 1.04)
    f = target / max(h, w * 0.95)
    nh, nw = max(1, int(round(h * f))), max(1, int(round(w * f)))
    nw = min(nw, size)
    nh = min(nh, size)
    scaled = cv2.resize(piece, (nw, nh), interpolation=cv2.INTER_AREA if f < 1 else cv2.INTER_CUBIC)
    x = (size - nw) // 2 + int(round(rng.uniform(-jitter, jitter)))
    if valign == "bottom":
        y = size - nh - int(round(size * rng.uniform(0.02, 0.08)))
    else:
        y = (size - nh) // 2
    y += int(round(rng.uniform(-jitter, jitter)))
    x = min(max(x, 0), size - nw)
    y = min(max(y, 0), size - nh)
    rgba = np.zeros((size, size, 4), np.float32)
    rgba[y:y + nh, x:x + nw] = scaled
    return rgba[..., :3], rgba[..., 3] / 255.0


def draw_grid(rng, sets, labels, size):
    """The 8x8 squares with pieces at ``size`` px per square: rgb float, silhouette float."""
    st = Style(rng, sets, size)
    S = size * 8
    out = np.zeros((S, S, 3), np.float32)
    sil = np.zeros((S, S), np.float32)
    font_dark = None
    if st.font_dark:
        font_dark = {}
        for k, v in st.set.dark.items():
            if k == "empty":
                font_dark[k] = cv2.resize(v, (size, size), interpolation=cv2.INTER_AREA).astype(np.float32)
            else:
                g, m = v
                font_dark[k] = (cv2.resize(g, (size, size), interpolation=cv2.INTER_AREA).astype(np.float32),
                                cv2.resize(m, (size, size), interpolation=cv2.INTER_AREA).astype(np.float32) / 255)
    for r in range(8):
        for c in range(8):
            label = labels[r * 8 + c]
            dark = (r + c) % 2 == 1
            y, x = r * size, c * size
            if font_dark is not None and dark:
                if label == "1":
                    g = font_dark["empty"]
                    out[y:y + size, x:x + size] = g[..., None] * (st.light / 255)
                else:
                    g, m = font_dark[label]
                    out[y:y + size, x:x + size] = g[..., None] * (st.light / 255)
                    sil[y:y + size, x:x + size] = m
                continue
            bg = st.square(rng, r, c)
            if label == "1":
                out[y:y + size, x:x + size] = bg
                continue
            rgb, alpha = fit_piece(st.piece(label), size, st.scale, st.valign, rng, st.jitter)
            if st.greyscale_pieces:
                rgb = np.repeat(rgb.mean(axis=2, keepdims=True), 3, axis=2)
            a = alpha[..., None]
            if dark and st.on_dark == "through" and label.isupper():
                # The pattern shows through a white piece's body; the ink stays dark.
                composed = np.minimum(bg, rgb) * a + bg * (1 - a)
            elif dark and st.on_dark == "halo":
                halo = cv2.dilate((alpha > 0.5).astype(np.uint8), np.ones((st.halo * 2 + 1,) * 2, np.uint8)).astype(np.float32)
                halo = cv2.GaussianBlur(halo, (0, 0), 0.6)[..., None]
                cleared = bg * (1 - halo) + st.light * halo
                composed = rgb * a + cleared * (1 - a)
            else:
                composed = rgb * a + bg * (1 - a)
            out[y:y + size, x:x + size] = composed
            sil[y:y + size, x:x + size] = alpha
    if rng.random() < MARKS:
        marks(rng, out, sil, labels, size)
    return out, sil, st


# ---------- things printed on the board that are not pieces ----------

MARKS = 0.4  # share of boards with marks
FONTS = [cv2.FONT_HERSHEY_SIMPLEX, cv2.FONT_HERSHEY_DUPLEX, cv2.FONT_HERSHEY_COMPLEX, cv2.FONT_HERSHEY_TRIPLEX,
         cv2.FONT_HERSHEY_PLAIN, cv2.FONT_HERSHEY_SCRIPT_SIMPLEX, cv2.FONT_HERSHEY_COMPLEX | cv2.FONT_ITALIC]
# No capital piece letters: some books print pieces as letters.
GLYPHS = list("123456789") * 3 + list("abcdefghxX+?!=#*o")


def _ink(rng):
    if rng.random() < 0.35:
        return np.array([rng.uniform(0, 255) for _ in range(3)], np.float32)
    return np.full(3, rng.uniform(0, 100), np.float32)


def _paint(out, layer, colour, alpha=1.0, where=None):
    a = layer.astype(np.float32)[..., None] / 255 * alpha
    if where is not None:
        a = a * where[..., None]
    out[:] = out * (1 - a) + colour * a


def marks(rng, out, sil, labels, size):
    """Numbers and letters, move dots and crosses, arrows, highlighted squares,
    coordinates inside the edge squares, smudges: none of them a piece."""
    S = size * 8
    empties = [i for i in range(64) if labels[i] == "1"]
    kinds = rng.sample(["text", "text", "dots", "arrows", "highlight", "coords", "smudge"], rng.randint(1, 3))
    for kind in set(kinds):
        layer = np.zeros((S, S), np.uint8)
        if kind == "text" and empties:
            font = rng.choice(FONTS)
            scale = size / 32 * rng.uniform(0.45, 1.3)
            th = max(1, int(round(size / 40 * rng.uniform(0.8, 3.5))))
            for i in rng.sample(empties, rng.randint(1, min(16, len(empties)))):
                r, c = divmod(i, 8)
                text = rng.choice(GLYPHS) if rng.random() < 0.85 else str(rng.randint(10, 99))
                (tw, tht), _ = cv2.getTextSize(text, font, scale, th)
                x = c * size + (size - tw) // 2 + rng.randint(-size // 8, size // 8)
                y = r * size + (size + tht) // 2 + rng.randint(-size // 8, size // 8)
                cv2.putText(layer, text, (x, y), font, scale, 255, th, cv2.LINE_AA)
            _paint(out, layer, _ink(rng))
        elif kind == "dots" and empties:
            shape = rng.choice(["dot", "ring", "cross", "square", "star", "star", "triangle"])
            rad = int(size * rng.uniform(0.08, 0.3))
            th = max(1, int(size * rng.uniform(0.03, 0.1)))
            for i in rng.sample(empties, rng.randint(1, min(10, len(empties)))):
                r, c = divmod(i, 8)
                cx, cy = c * size + size // 2, r * size + size // 2
                if shape == "dot":
                    cv2.circle(layer, (cx, cy), rad, 255, -1, cv2.LINE_AA)
                elif shape == "ring":
                    cv2.circle(layer, (cx, cy), rad, 255, th, cv2.LINE_AA)
                elif shape == "cross":
                    cv2.line(layer, (cx - rad, cy - rad), (cx + rad, cy + rad), 255, th, cv2.LINE_AA)
                    cv2.line(layer, (cx - rad, cy + rad), (cx + rad, cy - rad), 255, th, cv2.LINE_AA)
                elif shape in ("star", "triangle"):
                    # Stars and triangles mark key squares in many books.
                    points = rng.choice([5, 6, 8]) if shape == "star" else 3
                    big = max(rad, int(size * rng.uniform(0.2, 0.42)))
                    inner = big * rng.uniform(0.38, 0.55) if shape == "star" else big
                    turn = rng.uniform(0, 2 * np.pi)
                    steps = 2 * points if shape == "star" else points
                    poly = np.array([[cx + (big if k % 2 == 0 or shape == "triangle" else inner) * np.cos(turn + np.pi * 2 * k / steps),
                                      cy + (big if k % 2 == 0 or shape == "triangle" else inner) * np.sin(turn + np.pi * 2 * k / steps)]
                                     for k in range(steps)], np.int32)
                    if rng.random() < 0.75:
                        cv2.fillPoly(layer, [poly], 255, cv2.LINE_AA)
                    else:
                        cv2.polylines(layer, [poly], True, 255, th, cv2.LINE_AA)
                else:
                    q = min(rad, int(size * 0.15))
                    cv2.rectangle(layer, (cx - q, cy - q), (cx + q, cy + q), 255, -1)
            _paint(out, layer, _ink(rng), rng.uniform(0.5, 1.0))
        elif kind == "arrows":
            th = max(2, int(size * rng.uniform(0.06, 0.2)))
            for _ in range(rng.randint(1, 4)):
                a, b = rng.sample(range(64), 2)
                p = lambda i: ((i % 8) * size + size // 2, (i // 8) * size + size // 2)
                cv2.arrowedLine(layer, p(a), p(b), 255, th, cv2.LINE_AA, tipLength=min(0.5, size * 0.4 / max(1, np.hypot(*np.subtract(p(a), p(b))))))
            _paint(out, layer, _ink(rng), rng.uniform(0.45, 0.85))
        elif kind == "highlight":
            for i in rng.sample(range(64), rng.randint(1, 5)):
                r, c = divmod(i, 8)
                layer[r * size:(r + 1) * size, c * size:(c + 1) * size] = 255
            # Under the pieces, as screen diagrams highlight a move.
            _paint(out, layer, _ink(rng), rng.uniform(0.25, 0.6), where=1 - np.clip(sil, 0, 1))
        elif kind == "coords":
            font = rng.choice(FONTS[:4])
            scale = size / 32 * rng.uniform(0.3, 0.55)
            for i in range(8):
                cv2.putText(layer, "abcdefgh"[i], (i * size + size - int(size * 0.28), S - int(size * 0.06)), font, scale, 255, 1, cv2.LINE_AA)
                cv2.putText(layer, str(8 - i), (int(size * 0.05), i * size + int(size * 0.3)), font, scale, 255, 1, cv2.LINE_AA)
            _paint(out, layer, _ink(rng))
        elif kind == "smudge" and empties:
            nprng = np.random.default_rng(rng.randint(0, 1 << 30))
            for i in rng.sample(empties, rng.randint(1, min(12, len(empties)))):
                r, c = divmod(i, 8)
                blob = cv2.GaussianBlur(nprng.normal(0, 1, (size, size)).astype(np.float32), (0, 0), rng.uniform(1.5, 6))
                blob = np.clip(blob / (blob.std() + 1e-6), 0, None) * rng.uniform(8, 35)
                out[r * size:(r + 1) * size, c * size:(c + 1) * size] -= blob[..., None]
            np.clip(out, 0, 255, out=out)


# ---------- printing ----------

def degrade(rng, img, sil):
    """Simulate print and scan. img float RGB 0..255 at full size; returns uint8 and mask at same size."""
    S = img.shape[0]
    img = img.astype(np.float32)
    nprng = np.random.default_rng(rng.randint(0, 1 << 30))
    # Ink spread or thinning before sampling.
    if rng.random() < 0.25:
        k = rng.choice([2, 3])
        g = img.min(axis=2)
        if rng.random() < 0.5:
            img = cv2.erode(img, np.ones((k, k), np.uint8))
        else:
            img = cv2.dilate(img, np.ones((k, k), np.uint8))
    # Coarse resolution: down to a random square size, back up.
    px = rng.choice([14, 18, 22, 26, 30, 36, 44, 56, 64, 80, 96])
    small = cv2.resize(img, (px * 8, px * 8), interpolation=cv2.INTER_AREA)
    if rng.random() < 0.35:
        small = cv2.GaussianBlur(small, (0, 0), rng.uniform(0.3, 1.0))
    if rng.random() < 0.06 and px >= 36:
        # Halftone: a fine dot screen over the grey areas only.
        yy, xx = np.mgrid[0:small.shape[0], 0:small.shape[1]].astype(np.float32)
        f = rng.uniform(1.2, 2.2)
        screen = (np.sin(xx * f) * np.sin(yy * f) + 1) * 0.5
        g = small.mean(axis=2, keepdims=True)
        grey = (g > 40) & (g < 215)
        small = np.where(grey, np.where(g / 255 > screen[..., None], 245.0, 25.0), small)
    if rng.random() < 0.15:
        # One-bit scan.
        t = rng.uniform(90, 170)
        g = small.mean(axis=2, keepdims=True)
        small = np.repeat(np.where(g > t, 250.0, 15.0), 3, axis=2)
    small = np.clip(small, 0, 255)
    interp = rng.choice([cv2.INTER_LINEAR, cv2.INTER_CUBIC, cv2.INTER_NEAREST, cv2.INTER_AREA])
    img = cv2.resize(small, (S, S), interpolation=interp)
    if rng.random() < 0.3:
        img = cv2.GaussianBlur(img, (0, 0), rng.uniform(0.4, 1.6))
    # Paper colour, contrast, gamma.
    if rng.random() < 0.3:
        paper = np.array([rng.uniform(225, 255), rng.uniform(215, 250), rng.uniform(190, 240)], np.float32)
        img = img / 255 * paper
    if rng.random() < 0.5:
        lo, hi = rng.uniform(0, 50), rng.uniform(200, 255)
        img = lo + img / 255 * (hi - lo)
    if rng.random() < 0.3:
        img = 255 * (np.clip(img, 0, 255) / 255) ** rng.uniform(0.6, 1.6)
    if rng.random() < 0.5:
        img = img + nprng.normal(0, rng.uniform(1, 10), img.shape)
    img = np.clip(img, 0, 255).astype(np.uint8)
    if rng.random() < 0.4:
        q = rng.randint(15, 85)
        ok, enc = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, q])
        img = cv2.imdecode(enc, cv2.IMREAD_UNCHANGED)
    if rng.random() < 0.3:
        img = np.repeat(cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)[..., None], 3, axis=2)
    return img, sil


def add_frame(rng, img, size):
    """Paper margin and a printed border around the grid; returns canvas and grid rect."""
    S = img.shape[0]
    pad = int(size * rng.uniform(0.6, 1.0))
    canvas = np.full((S + 2 * pad, S + 2 * pad, 3), 255, np.uint8)
    canvas[pad:pad + S, pad:pad + S] = np.clip(img, 0, 255).astype(np.uint8)
    style = rng.random()
    if style < 0.75:
        t = max(1, int(round(size * rng.uniform(0.01, 0.08))))
        g = rng.uniform(0, 60)
        gap = 0 if rng.random() < 0.7 else int(size * rng.uniform(0.03, 0.12))
        o = gap
        cv2.rectangle(canvas, (pad - o - t, pad - o - t), (pad + S + o + t - 1, pad + S + o + t - 1), (g, g, g), t)
        if gap and rng.random() < 0.5:
            cv2.rectangle(canvas, (pad - 1, pad - 1), (pad + S, pad + S), (g, g, g), 1)
    if rng.random() < 0.3:
        font = cv2.FONT_HERSHEY_SIMPLEX
        sc = size / 64 * 0.7
        for i in range(8):
            cv2.putText(canvas, "abcdefgh"[i], (pad + i * size + size // 3, pad + S + int(size * 0.55)), font, sc, (30, 30, 30), max(1, size // 40))
            cv2.putText(canvas, str(8 - i), (max(0, pad - int(size * 0.5)), pad + i * size + size * 2 // 3), font, sc, (30, 30, 30), max(1, size // 40))
    return canvas, pad


def make_board(rng, sets, positions=None, out=512, render=96):
    """One synthetic diagram: grid image (out x out x 3 uint8), labels, silhouette (out x out float)."""
    if positions and rng.random() < 0.5:
        labels = list(rng.choice(positions))
        if rng.random() < 0.3:  # drop or add a few pieces
            for _ in range(rng.randint(1, 4)):
                labels[rng.randrange(64)] = rng.choice(LABELS) if rng.random() < 0.5 else "1"
    else:
        labels = random_position(rng)
    size = render
    img, sil, st = draw_grid(rng, sets, labels, size)
    canvas, pad = add_frame(rng, img, size)
    full_sil = np.zeros(canvas.shape[:2], np.float32)
    full_sil[pad:pad + 8 * size, pad:pad + 8 * size] = sil
    # Small rotation, as on a scanned page.
    if rng.random() < 0.3:
        h, w = canvas.shape[:2]
        m = cv2.getRotationMatrix2D((w / 2, h / 2), rng.uniform(-1.2, 1.2), 1.0)
        canvas = cv2.warpAffine(canvas, m, (w, h), flags=cv2.INTER_LINEAR, borderValue=(255, 255, 255))
        full_sil = cv2.warpAffine(full_sil, m, (w, h), flags=cv2.INTER_LINEAR)
    canvas, full_sil = degrade(rng, canvas, full_sil)
    scale = out / (8 * size)
    canvas = cv2.resize(canvas, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    full_sil = cv2.resize(full_sil, (canvas.shape[1], canvas.shape[0]), interpolation=cv2.INTER_AREA)
    rect = tuple(int(round(v * scale)) for v in (pad, pad, 8 * size, 8 * size))
    _, _, washed = hide_invisible(canvas, labels, full_sil.copy(), rect)
    if washed:
        # A piece the printing wiped out makes an impossible example; draw another board.
        return make_board(rng, sets, positions, out, render)
    return canvas, labels, full_sil, tuple(int(round(v * scale)) for v in (pad, pad, 8 * size, 8 * size)), st


if __name__ == "__main__":
    import sys
    sets = load_sets(sys.argv[1])
    rng = random.Random(int(sys.argv[3]) if len(sys.argv) > 3 else 0)
    tiles = []
    for i in range(16):
        img, labels, sil, (x, y, w, h), st = make_board(rng, sets)
        grid = cv2.resize(img[y:y + h, x:x + w], (256, 256), interpolation=cv2.INTER_AREA)
        m = cv2.resize(sil[y:y + h, x:x + w], (256, 256))
        over = grid.copy()
        over[..., 0] = np.maximum(over[..., 0], (m * 160).astype(np.uint8))
        tiles.append(np.concatenate([grid, over], axis=1))
    rows = [np.concatenate(tiles[i:i + 2], axis=1) for i in range(0, 16, 2)]
    Image.fromarray(np.concatenate(rows, axis=0)).save(sys.argv[2])


def hide_invisible(img, labels, sil, rect):
    """Pieces the printing wiped out (a pale piece on a pale square) become empty squares."""
    x, y, w, h = rect
    gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY).astype(np.float32)
    grid = gray[y:y + h, x:x + w]
    labels = list(labels)
    changed = 0
    for i, lab in enumerate(labels):
        if lab == "1":
            continue
        r, c = divmod(i, 8)
        y0, y1 = int(y + r * h / 8), int(y + (r + 1) * h / 8)
        x0, x1 = int(x + c * w / 8), int(x + (c + 1) * w / 8)
        tile = gray[y0:y1, x0:x1]
        m = sil[y0:y1, x0:x1] > 0.5
        if m.sum() < 4:
            labels[i] = "1"
            sil[y0:y1, x0:x1] = 0
            changed += 1
            continue
        inside = tile[m]
        outside = tile[~m] if (~m).sum() > 4 else tile.ravel()
        edge = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
        # Visible if the piece's outline or body differs from the square around it.
        contrast = max(abs(float(np.median(inside)) - float(np.median(outside))), float(np.percentile(np.abs(tile[edge] - np.median(outside)), 75)) if edge.any() else 0)
        if contrast < 18 and tile.std() < 10:
            labels[i] = "1"
            sil[y0:y1, x0:x1] = 0
            changed += 1
    return labels, sil, changed
