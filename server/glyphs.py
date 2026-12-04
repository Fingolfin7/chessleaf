"""Tell White's pieces from Black's by how one book prints them.

The tile model was trained on screen diagrams. Print fonts that shade their
white pieces make it call a white queen black, and no rule applied to a
single square separates the two. Within one book, though, a piece on a given
square shade is printed from just two glyphs: outlined for White and filled
for Black. Sorting a book's own examples of a piece into those two glyphs
shows which is which, however alike they look, and the rules of chess say
whether the sorting can be trusted: a real division leaves fewer positions
with three rooks or two queens on one side, and a false one leaves more.

Only colour is decided here. Which piece it is, and whether a square is
empty, stay with the tile model.
"""
from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np

# Raised whenever learning improves, so books taught by an earlier version learn again.
VERSION = 2
TILE = 64
TYPES = "KQRBNP"
MIN_SAMPLES = 8
_REACH = TILE // 16


def board_tiles(crop: np.ndarray) -> np.ndarray:
    """Cut a grayscale board crop into an 8x8 grid of TILE-sized squares."""
    side = TILE * 8
    shrink = crop.shape[0] >= side and crop.shape[1] >= side
    board = cv2.resize(crop, (side, side), interpolation=cv2.INTER_AREA if shrink else cv2.INTER_CUBIC)
    return board.reshape(8, TILE, 8, TILE).swapaxes(1, 2)


def _align(tile: np.ndarray, reference: np.ndarray) -> np.ndarray:
    """Shift a tile by whole pixels onto the reference glyph."""
    margin = TILE // 12
    padded = cv2.copyMakeBorder(tile, _REACH, _REACH, _REACH, _REACH, cv2.BORDER_REPLICATE)
    window = padded[margin:TILE - margin + 2 * _REACH, margin:TILE - margin + 2 * _REACH]
    scores = cv2.matchTemplate(window, reference[margin:TILE - margin, margin:TILE - margin], cv2.TM_CCOEFF_NORMED)
    _, _, _, (dx, dy) = cv2.minMaxLoc(np.nan_to_num(scores))
    return padded[dy:dy + TILE, dx:dx + TILE]


def _interior(aligned: np.ndarray) -> np.ndarray:
    """Pixels well inside the filled glyph: dark in nearly every example."""
    dark = (np.percentile(aligned, 15, axis=0) < 90).astype(np.uint8)
    count, parts, stats, _ = cv2.connectedComponentsWithStats(dark)
    if count > 1:
        dark = (parts == 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))).astype(np.uint8)
    return cv2.erode(dark, np.ones((3, 3), np.uint8), iterations=max(1, TILE // 24)).astype(bool)


def _light(tile: np.ndarray, mask: np.ndarray) -> float:
    """Share of the glyph's interior that is paper rather than ink (as a root)."""
    low, high = np.percentile(tile, (2, 98))
    middle = (float(low) + float(high)) / 2 if high - low > 40 else 128.0
    return float(np.sqrt((tile[mask] > middle).mean()))


def _lighter_half(values: np.ndarray) -> tuple[np.ndarray, bool] | None:
    """A first guess at the outlined glyphs: the best split of interior lightness.

    Also says whether the split is clear on its own. A white piece printed
    over hatching shows the hatching through its body, so it is barely
    lighter than the filled glyph; such a guess is kept, but only as a start.
    """
    ordered = np.sort(values)
    smallest = max(3, round(len(ordered) * .08))
    best = None
    for index in range(smallest, len(ordered) - smallest + 1):
        low, high = ordered[:index], ordered[index:]
        spread = np.sqrt((low.var() * len(low) + high.var() * len(high)) / len(ordered))
        apart = float((high.mean() - low.mean()) / (spread + .02))
        if best is None or apart > best[0]:
            best = (apart, (float(low[-1]) + float(high[0])) / 2, float(high.mean() - low.mean()))
    if best is None or best[0] < 2 or best[2] < .05:
        return None
    return values > best[1], best[0] >= 3 and best[2] >= .1


def oddness(labels: np.ndarray) -> int:
    """How far a reading strays from what a chess position can hold.

    Counts missing or extra kings, more pieces of a kind than a side starts
    with, and two bishops of one side on the same square shade. Promotions
    make a real position score now and then; a misread colour does so often.
    """
    total = 0
    shade = np.indices((8, 8)).sum(axis=0) % 2
    for white in (True, False):
        count = {kind: int(np.count_nonzero(labels == (kind if white else kind.lower()))) for kind in TYPES}
        total += abs(count["K"] - 1) + max(0, count["Q"] - 1) + max(0, count["R"] - 2) + max(0, count["N"] - 2) + max(0, count["P"] - 8)
        bishop = labels == ("B" if white else "b")
        total += sum(max(0, int(np.count_nonzero(bishop & (shade == tone))) - 1) for tone in (0, 1))
    return total


def _fit(tiles: np.ndarray) -> dict | None:
    """Sort one piece's examples into its two glyphs.

    The lightness split only starts the sorting. Each example then joins the
    glyph whose average it resembles more, which weighs every interior pixel
    by how much it differs between the two; that finds a white queen whose
    only light is a sliver at its base, or whose body is filled with the
    square's hatching. When lightness alone gave only a weak start, the
    sorting is kept only if it ends with every example clearly on one side.
    """
    reference = np.median(tiles, axis=0).astype(np.uint8)
    for _ in range(2):
        aligned = np.stack([_align(tile, reference) for tile in tiles])
        reference = np.median(aligned, axis=0).astype(np.uint8)
    mask = _interior(aligned)
    if mask.sum() < TILE * TILE * .04:
        return None
    guess = _lighter_half(np.array([_light(tile, mask) for tile in aligned]))
    if guess is None:
        return None
    white, clear = guess
    pixels = aligned[:, mask].astype(np.float32) / 255
    for _ in range(10):
        if white.sum() < 3 or (~white).sum() < 3:
            return None
        outlined, filled = pixels[white].mean(axis=0), pixels[~white].mean(axis=0)
        axis = outlined - filled
        offset = float((outlined @ outlined - filled @ filled) / 2)
        again = pixels @ axis - offset > 0
        if (again == white).all():
            break
        white = again
    if outlined.mean() < filled.mean():
        axis, offset, white = -axis, -offset, ~white
    scores = pixels @ axis - offset
    if not clear:
        # Two real glyphs leave a margin between their examples; noise does not.
        apart = scores[white].mean() - scores[~white].mean()
        if scores[white].min() - scores[~white].max() < .25 * apart:
            return None
    return {"reference": reference, "mask": mask, "axis": axis, "offset": offset,
            "spread": float(scores[white].mean() - scores[~white].mean()), "is_white": white}


def learn(boards: list[tuple[np.ndarray, np.ndarray]]) -> dict:
    """Find how this book divides White from Black, for each piece and square shade.

    ``boards`` holds, for each sampled diagram, its 8x8 grid of TILE-sized
    grayscale squares and the tile model's 8x8 reading. A division is kept
    only when using it makes the sampled positions more like chess positions:
    the glyphs propose and the rules of the game decide.
    """
    model = {}
    for kind in TYPES:
        for shade in (0, 1):
            where = [(index, row, column) for index, (_, labels) in enumerate(boards)
                     for row in range(8) for column in range(8)
                     if labels[row, column].upper() == kind and (row + column) % 2 == shade]
            if len(where) < MIN_SAMPLES:
                continue
            group = _fit(np.stack([boards[index][0][row, column] for index, row, column in where]))
            if group is None:
                continue
            revised: dict[int, np.ndarray] = {}
            changed = 0
            for (index, row, column), white in zip(where, group.pop("is_white")):
                label = kind if white else kind.lower()
                if boards[index][1][row, column] != label:
                    revised.setdefault(index, boards[index][1].copy())[row, column] = label
                    changed += 1
            shift = [oddness(boards[index][1]) - oddness(labels) for index, labels in revised.items()]
            better, worse = sum(value > 0 for value in shift), sum(value < 0 for value in shift)
            # One sound position can look odd, so a single gain proves nothing,
            # and a true division makes almost no position worse.
            if better >= 2 and worse <= round(better * .1) and sum(shift) >= 2:
                model[kind + str(shade)] = {**group, "changed": changed, "better": better, "worse": worse, "count": len(where)}
    return model


def apply(model: dict, tiles: np.ndarray, labels: np.ndarray, confidences: np.ndarray,
          kinds: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Re-read the colour of each piece on one board from the book's glyphs.

    ``labels`` is the 8x8 reading in image order and ``confidences`` the
    matching a1..h8 list. ``kinds`` gives, in the same order as confidences,
    how sure the tile model is of the piece type regardless of colour.
    """
    labels = labels.copy()
    confidences = confidences.copy()
    for row in range(8):
        for column in range(8):
            label = labels[row, column]
            group = model.get(label.upper() + str((row + column) % 2)) if label != "1" else None
            if group is None:
                continue
            aligned = _align(tiles[row, column], group["reference"])
            score = float(aligned[group["mask"]].astype(np.float32) / 255 @ group["axis"]) - group["offset"]
            decided = label.upper() if score > 0 else label.lower()
            square = (7 - row) * 8 + column
            if decided != label:
                labels[row, column] = decided
                if kinds is not None:
                    confidences[square] = kinds[square]
            # A glyph midway between the two is a damaged print; have it checked.
            if abs(score) < .12 * group["spread"]:
                confidences[square] = min(confidences[square], .6)
    return labels, confidences


def save(path: Path, model: dict) -> None:
    arrays = {}
    facts = {}
    for key, group in model.items():
        for name in ("reference", "mask", "axis"):
            arrays[f"{key}_{name}"] = group[name]
        facts[key] = {name: group[name] for name in ("offset", "spread", "changed", "better", "worse", "count")}
    temporary = path.with_name(path.name + ".tmp.npz")
    np.savez_compressed(temporary, facts=np.array(json.dumps(facts)), **arrays)
    temporary.replace(path)


def load(path: Path) -> dict:
    try:
        with np.load(path) as stored:
            facts = json.loads(str(stored["facts"]))
            return {key: {**group, **{name: stored[f"{key}_{name}"] for name in ("reference", "mask", "axis")}}
                    for key, group in facts.items()}
    except (OSError, ValueError, KeyError):
        return {}
