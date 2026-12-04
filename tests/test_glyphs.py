"""A book's own glyphs settle which side a piece belongs to. Synthetic artwork only."""
import cv2
import numpy as np

from server import glyphs

T = glyphs.TILE
RNG = np.random.default_rng(7)


def square(shade: int) -> np.ndarray:
    tile = np.full((T, T), 255, np.uint8)
    if shade:
        for offset in range(-T, T, 6):
            cv2.line(tile, (offset, T), (offset + T, 0), 0, 1)
    return tile


def glyph(kind: str, white: bool, shade: int) -> np.ndarray:
    """A crown or a tower. White is shaded with stripes, as some print fonts do."""
    tile = square(shade)
    body = np.array([[14, 52], [50, 52], [54, 18], [44, 30], [32, 14], [20, 30], [10, 18]] if kind == "Q"
                    else [[16, 52], [48, 52], [48, 14], [40, 14], [40, 22], [24, 22], [24, 14], [16, 14]], np.int32)
    cv2.fillPoly(tile, [body], 0)
    if white:
        # Mostly ink, like a shaded queen: only thin slits of paper show.
        for y in (36, 42, 47):
            cv2.line(tile, (20, y), (44, y), 255, 1)
    shift = RNG.integers(-2, 3, 2)
    tile = np.roll(tile, tuple(shift), (0, 1))
    return np.clip(tile.astype(int) + RNG.normal(0, 6, tile.shape), 0, 255).astype(np.uint8)


def board(pieces: dict[tuple[int, int], str]) -> np.ndarray:
    tiles = np.stack([np.stack([square((row + column) % 2) for column in range(8)]) for row in range(8)])
    for (row, column), label in pieces.items():
        tiles[row, column] = glyph(label.upper(), label.isupper(), (row + column) % 2)
    return tiles


def sample(count: int, misread: str = "Q"):
    """Boards with both queens and four rooks; the tile model calls ``misread`` black."""
    boards = []
    truths = []
    for index in range(count):
        flip = index % 2
        truth = {(0, flip): "q", (7, flip): "Q", (0, 4 + flip): "r", (1, 5 - flip): "r", (7, 4 + flip): "R", (6, 5 - flip): "R"}
        read = np.full((8, 8), "1")
        for where, label in truth.items():
            read[where] = label.lower() if label in misread else label
        boards.append((board(truth), read))
        truths.append(truth)
    return boards, truths


def test_oddness_counts_what_a_position_cannot_hold():
    labels = np.full((8, 8), "1")
    labels[0, 0], labels[7, 7] = "k", "K"
    assert glyphs.oddness(labels) == 0
    labels[0, 1] = labels[0, 2] = "q"
    labels[3, 3] = labels[4, 4] = "b"  # both on light squares
    assert glyphs.oddness(labels) == 2
    labels[7, 7] = "1"
    assert glyphs.oddness(labels) == 3


def test_a_shaded_white_queen_read_as_black_is_recovered():
    boards, truths = sample(16)
    model = glyphs.learn(boards)
    assert {"Q0", "Q1"} <= set(model)
    # Rooks were read correctly, so the book has nothing to teach about them.
    assert "R0" not in model and "R1" not in model
    unseen, unseen_truths = sample(6)
    for (tiles, read), truth in zip(unseen, unseen_truths):
        labels, confidences = glyphs.apply(model, tiles, read, np.full(64, .9), np.full(64, .95))
        for where, label in truth.items():
            assert labels[where] == label
        row, column = next(where for where, label in truth.items() if label == "Q")
        assert confidences[(7 - row) * 8 + column] == .95


def test_a_correctly_read_book_is_left_alone():
    boards, _ = sample(16, misread="")
    assert glyphs.learn(boards) == {}


def test_two_glyphs_alone_do_not_justify_changing_a_reading():
    # The black queen on a light square is printed two ways in this book, and
    # every board also has White's queen. Calling the striped ones white would
    # give White two queens each time, so nothing is learned from the split.
    boards = []
    for index in range(16):
        tiles = board({(0, 0): "Q" if index % 2 else "q", (7, 0): "Q"})
        read = np.full((8, 8), "1")
        read[0, 0], read[7, 0] = "q", "Q"
        boards.append((tiles, read))
    assert glyphs.learn(boards) == {}


def see_through(white: bool, rng: np.random.Generator) -> np.ndarray:
    """A queen on a hatched square, in a font whose white pieces are only an
    outline: the hatching shows through the white body, so it is barely
    lighter than the filled black queen, whose paper bands print more or less
    clearly from one diagram to the next."""
    tile = square(1)
    body = np.array([[14, 52], [50, 52], [54, 18], [44, 30], [32, 14], [20, 30], [10, 18]], np.int32)
    if white:
        inside = np.zeros((T, T), bool)
        inside[cv2.fillPoly(np.zeros((T, T), np.uint8), [body], 1) > 0] = True
        hatching = np.full((T, T), 255, np.uint8)
        for offset in range(-T, T, 10):
            cv2.line(hatching, (offset, T), (offset + T, 0), 0, 3)
        tile[inside] = hatching[inside]
        cv2.polylines(tile, [body], True, 0, 3)
    else:
        cv2.fillPoly(tile, [body], 0)
        for y in (38, 44):
            width = int(np.clip(round(2 + rng.normal(0, 1)), 0, 4))
            if width:
                cv2.line(tile, (16, y), (48, y), 255, width)
    tile = np.roll(tile, tuple(rng.integers(-2, 3, 2)), (0, 1))
    return np.clip(tile.astype(int) + rng.normal(0, 6, tile.shape), 0, 255).astype(np.uint8)


def test_a_white_queen_showing_the_hatching_through_is_recovered():
    # Queens on hatched squares only; the tile model calls a third of White's black.
    # Lightness alone splits these too weakly to trust; the glyph shapes do not.
    rng = np.random.default_rng(1)
    boards = []
    for index in range(18):
        flip = index % 2
        truth = {(0, 1 + flip * 2): "q", (7, flip * 2): "Q", (0, 0): "k", (7, 7): "K"}
        tiles = board({where: label for where, label in truth.items() if label in "kK"})
        read = np.full((8, 8), "1")
        for where, label in truth.items():
            if label in "qQ":
                tiles[where] = see_through(label == "Q", rng)
            read[where] = "q" if label == "Q" and index % 3 == 0 else label
        boards.append((tiles, read, truth))
    model = glyphs.learn([(tiles, read) for tiles, read, _ in boards])
    assert "Q1" in model
    for tiles, read, truth in boards:
        labels, _ = glyphs.apply(model, tiles, read, np.full(64, .9))
        assert all(labels[where] == label for where, label in truth.items())


def test_too_few_examples_teach_nothing():
    boards, _ = sample(3)
    assert glyphs.learn(boards) == {}


def test_model_survives_saving(tmp_path):
    boards, truths = sample(16)
    model = glyphs.learn(boards)
    glyphs.save(tmp_path / "glyphs.npz", model)
    restored = glyphs.load(tmp_path / "glyphs.npz")
    assert set(restored) == set(model)
    tiles, read = boards[0]
    first, _ = glyphs.apply(model, tiles, read, np.ones(64))
    second, _ = glyphs.apply(restored, tiles, read, np.ones(64))
    assert (first == second).all()
    assert glyphs.load(tmp_path / "missing.npz") == {}


def test_board_tiles_cuts_any_crop_into_squares():
    crop = np.zeros((200, 208), np.uint8)
    crop[:25, :26] = 255
    tiles = glyphs.board_tiles(crop)
    assert tiles.shape == (8, 8, T, T)
    assert tiles[0, 0].mean() > 200 and tiles[0, 1].mean() < 50
