"""Review sheets for hand labelling: the printed board with a proposed reading
stamped on each square (a white tag for White's pieces, a black tag for
Black's, a red frame where two readings disagree).

    from sheet import board_sheet
"""
import random

import cv2
import numpy as np

import data

FONT = cv2.FONT_HERSHEY_DUPLEX


def board_sheet(path, inner, labels, other=None, side=640, title=""):
    img, rect = data.board_crop(path, inner)
    crop, _ = data.jitter_crop(img, rect, random.Random(0), amount=0, scale=0, out=side)
    sq = side / 8
    canvas = np.full((side + 28, side + 22, 3), 255, np.uint8)
    canvas[28:, 22:] = crop
    for i in range(8):
        cv2.putText(canvas, "abcdefgh"[i], (22 + int(i * sq + sq / 2 - 5), 20), FONT, 0.55, (0, 0, 160), 1)
        cv2.putText(canvas, str(8 - i), (3, 28 + int(i * sq + sq / 2 + 6)), FONT, 0.55, (0, 0, 160), 1)
    for k in range(9):
        p = int(round(k * sq))
        cv2.line(canvas, (22 + p, 28), (22 + p, 28 + side - 1), (0, 170, 255), 1)
        cv2.line(canvas, (22, 28 + p), (22 + side - 1, 28 + p), (0, 170, 255), 1)
    for r in range(8):
        for c in range(8):
            lab = labels[r * 8 + c]
            x0, y0 = 22 + int(c * sq), 28 + int(r * sq)
            if other is not None and other[r * 8 + c] != lab:
                cv2.rectangle(canvas, (x0 + 1, y0 + 1), (x0 + int(sq) - 2, y0 + int(sq) - 2), (230, 0, 0), 3)
                o = other[r * 8 + c]
                tag(canvas, x0 + int(sq) - 25, y0 + int(sq) - 25, o, alt=True)
            if lab != "1":
                tag(canvas, x0 + 2, y0 + 2, lab)
    if title:
        cv2.putText(canvas, title[:70], (24, 14), FONT, 0.4, (90, 90, 90), 1)
    return canvas


def tag(canvas, x, y, lab, alt=False):
    """Blue tag for a White piece, red for Black, amber dot for empty (second opinion only)."""
    if lab == "1":
        bg, text = (255, 190, 0), "-"
    elif lab.isupper():
        bg, text = (20, 90, 255), lab
    else:
        bg, text = (220, 0, 0), lab.upper()
    s = 22
    cv2.rectangle(canvas, (x, y), (x + s, y + s), bg, -1)
    if alt:
        cv2.rectangle(canvas, (x, y), (x + s, y + s), (0, 0, 0), 2)
    cv2.putText(canvas, text, (x + 4, y + 18), FONT, 0.65, (255, 255, 255), 2)


def pair(a, b):
    h = max(a.shape[0], b.shape[0])
    pad = lambda im: np.pad(im, ((0, h - im.shape[0]), (0, 6), (0, 0)), constant_values=255)
    return np.concatenate([pad(a), pad(b)], axis=1)
