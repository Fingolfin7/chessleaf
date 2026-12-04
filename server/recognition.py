"""Recognise printed diagrams and recover movable artwork from their pixels.

Tile model: @scoriiu/fenshot, MIT. See THIRD_PARTY_NOTICES.md.
No board positions, book coordinates, or book artwork are bundled here.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import chess
import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

from . import glyphs as book_glyphs
from .cloud import hosted

ROOT = Path(__file__).resolve().parents[1]
LABELS = "1KQRBNPkqrbnp"


@lru_cache(maxsize=1)
def session():
    candidates = [ROOT / "server/models/chess-tiles-v2.onnx", ROOT / "node_modules/@scoriiu/fenshot/model/chess-tiles-v2.onnx"]
    model = next((p for p in candidates if p.exists()), None)
    if model is None:
        raise RuntimeError("Diagram recognition model is missing. Run npm install first.")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1 if hosted() else 2
    if hosted():
        options.enable_cpu_mem_arena = False
    return ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])


def page_scale(width: float, height: float) -> float:
    """Render at 144 dpi, but give small-format pages enough pixels to read."""
    longest = max(width, height, 1)
    return min(2400 / longest, max(2, 1200 / longest))


def board_candidates(gray: np.ndarray) -> list[tuple[int, int, int, int]]:
    """Find rectangular printed board borders; verify checkerboard alternation."""
    _, ink = cv2.threshold(gray, 140, 255, cv2.THRESH_BINARY_INV)
    contours, _ = cv2.findContours(ink, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    h, w = gray.shape
    boxes = []
    for c in contours:
        x, y, bw, bh = cv2.boundingRect(c)
        if bw < max(88, w * .09) or bh < 88 or not .96 < bw / bh < 1.04:
            continue
        if bw > min(w, h) * .95:
            continue
        if cv2.contourArea(c) < bw * bh * .88:
            continue
        crop = gray[y+2:y+bh-2, x+2:x+bw-2]
        small = cv2.resize(crop, (256, 256), interpolation=cv2.INTER_AREA)
        means = np.array([[small[r*32+5:r*32+27, f*32+5:f*32+27].mean() for f in range(8)] for r in range(8)])
        parity = np.indices((8,8)).sum(axis=0) % 2
        contrast = abs(float(means[parity == 0].mean() - means[parity == 1].mean()))
        if contrast < 12:
            continue
        boxes.append((x,y,bw,bh))
    # An outer border also contains many smaller square contours. Keep largest.
    kept = []
    for b in sorted(boxes, key=lambda b:b[2]*b[3], reverse=True):
        x,y,w,h = b
        if any(x >= a-3 and y >= c-3 and x+w <= a+bw+3 and y+h <= c+bh+3 for a,c,bw,bh in kept):
            continue
        kept.append(b)
    return sorted(kept, key=lambda b:(b[1],b[0]))


_PARITY = np.indices((8, 8)).sum(axis=0) % 2
_TEMPLATE_SQUARE = 4
_TEMPLATE = np.kron(np.where(_PARITY == 0, 255, 0), np.ones((_TEMPLATE_SQUARE, _TEMPLATE_SQUARE))).astype(np.uint8)


def pattern_candidates(gray: np.ndarray, min_side: float) -> list[tuple[float, int, int, int, int]]:
    """Find 8x8 light/dark alternation at any size, with or without a border.

    Many books print diagrams with a faint frame, coordinates outside the
    board, or coloured squares, so a dark rectangular outline cannot be
    required. A correctly printed board always has a light top-left square,
    which also rejects alignments that are one square off.
    """
    h, w = gray.shape
    side = _TEMPLATE.shape[0]
    # Squares are compared at four pixels each, so half resolution loses nothing.
    base = cv2.resize(gray, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA) if min_side >= side * 2 else gray
    found = []
    size = float(min_side)
    while size <= min(w, h):
        factor = side / size
        small = cv2.resize(base, (max(side, round(w * factor)), max(side, round(h * factor))), interpolation=cv2.INTER_AREA)
        # Solid black pieces would otherwise outweigh pale or hatched squares.
        small = np.maximum(small, 150)
        response = np.nan_to_num(cv2.matchTemplate(small, _TEMPLATE, cv2.TM_CCOEFF_NORMED), nan=0, posinf=0, neginf=0)
        response[response > 1.001] = 0
        for _ in range(48):
            _, value, _, (px, py) = cv2.minMaxLoc(response)
            if value < .3:
                break
            found.append((float(value), round(px / factor), round(py / factor), round(size), round(size)))
            cv2.rectangle(response, (px - side // 2, py - side // 2), (px + side // 2, py + side // 2), -1, -1)
        size *= 1.04
    kept = []
    for item in sorted(found, reverse=True):
        _, x, y, bw, bh = item
        # A weaker match sharing half a board is the same diagram, misaligned.
        if all(_overlap((x, y, bw, bh), other[1:]) < .25 for other in kept):
            kept.append(item)
    return kept


def _overlap(a, b) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    iw = min(ax + aw, bx + bw) - max(ax, bx)
    ih = min(ay + ah, by + bh) - max(ay, by)
    if iw <= 0 or ih <= 0:
        return 0.0
    return iw * ih / (aw * ah + bw * bh - iw * ih)


def _axis_profile(integral: np.ndarray, start: int, length: int, across: int, span: int, reach: int) -> tuple[np.ndarray, int]:
    """Signed light/dark transition strength along one axis of ``integral``.

    Rows of squares alternate, so every band's left-right difference is
    summed with its own sign. The result peaks, with alternating sign, at the
    seven interior grid lines.
    """
    limit = integral.shape[1] - 1
    low = max(0, across - reach)
    high = min(limit, across + span + reach)
    width = max(2, round(span / 8 * .2))
    total = np.zeros(high - low + 1)
    for band in range(8):
        top = round(start + (band + .15) * length / 8)
        bottom = round(start + (band + .85) * length / 8)
        top = max(0, min(integral.shape[0] - 2, top))
        bottom = max(top + 1, min(integral.shape[0] - 1, bottom))
        cumulative = (integral[bottom, low:high + 1] - integral[top, low:high + 1]) / (bottom - top)
        positions = np.arange(high - low + 1)
        right = cumulative[np.minimum(positions + width, high - low)] - cumulative[positions]
        left = cumulative[positions] - cumulative[np.maximum(positions - width, 0)]
        total += (1 if band % 2 == 0 else -1) * (right - left) / width
    return total, low


def _fit_axis(profile: np.ndarray, origin: int, start: int, span: int, reach: int) -> tuple[int, int, float]:
    lines = np.arange(1, 8)
    signs = np.where(lines % 2 == 0, 1.0, -1.0)
    spans = np.arange(max(16, span - 2 * reach), span + 2 * reach + 1)
    starts = np.arange(start - reach, start + reach + 1)
    offsets = np.rint(lines[None, :] * spans[:, None] / 8).astype(int)
    index = starts[None, :, None] - origin + offsets[:, None, :]
    valid = (index[:, :, 0] >= 0) & (index[:, :, -1] < len(profile))
    scores = (profile[np.clip(index, 0, len(profile) - 1)] * signs).sum(axis=2)
    scores[~valid] = -np.inf
    i, j = np.unravel_index(np.argmax(scores), scores.shape)
    return int(starts[j]), int(spans[i]), float(scores[i, j])


def refine_grid(gray: np.ndarray, rect: tuple[int, int, int, int], integral: np.ndarray | None = None) -> tuple[int, int, int, int]:
    """Snap an approximate board rectangle to the printed square boundaries."""
    if integral is None:
        integral = cv2.integral(gray, sdepth=cv2.CV_64F)
    x, y, w, h = rect
    for _ in range(2):
        reach = max(3, round(w * .05))
        profile, origin = _axis_profile(integral, y, h, x, w, reach * 3)
        x, w, _ = _fit_axis(profile, origin, x, w, reach)
        reach = max(3, round(h * .05))
        profile, origin = _axis_profile(integral.T, x, w, y, h, reach * 3)
        y, h, _ = _fit_axis(profile, origin, y, h, reach)
    return x, y, w, h


def grid_quality(gray: np.ndarray, rect: tuple[int, int, int, int], integral: np.ndarray | None = None) -> tuple[float, float]:
    """Correlation and contrast of square colours, sampled at square corners.

    Pieces sit in the middle of a square. The median of four corner samples
    measures the printed square itself, even on a crowded board.
    """
    if integral is None:
        integral = cv2.integral(gray, sdepth=cv2.CV_64F)
    x, y, w, h = rect
    height, width = gray.shape
    if x < 0 or y < 0 or x + w > width or y + h > height or w < 32 or h < 32:
        return 0.0, 0.0
    values = np.zeros((8, 8))
    sw, sh = w / 8, h / 8
    pw, ph = max(2, round(sw * .16)), max(2, round(sh * .16))
    for r in range(8):
        for c in range(8):
            samples = []
            for fy in (.1, .9):
                for fx in (.1, .9):
                    left = round(x + (c + fx) * sw - (pw if fx > .5 else 0))
                    top = round(y + (r + fy) * sh - (ph if fy > .5 else 0))
                    left = max(0, min(width - pw, left)); top = max(0, min(height - ph, top))
                    samples.append((integral[top + ph, left + pw] - integral[top, left + pw] - integral[top + ph, left] + integral[top, left]) / (pw * ph))
            values[r, c] = np.median(samples)
    light, dark = values[_PARITY == 0], values[_PARITY == 1]
    contrast = float(light.mean() - dark.mean())
    spread = values.std()
    if spread < 1e-6:
        return 0.0, contrast
    correlation = float(((values - values.mean()) * np.where(_PARITY == 0, 1, -1)).mean() / spread)
    # Every rank and file of a real board alternates. A rectangle that takes
    # in the foot of one diagram, the caption, and the head of the next has
    # plain paper across its middle, however regular the rest looks. One weak
    # line is allowed: a frame or a slightly loose edge can flatten it.
    signed = (values - values.mean()) * np.where(_PARITY == 0, 1, -1)
    lines = np.sort(np.concatenate([signed.mean(axis=0), signed.mean(axis=1)]))
    if contrast > 0 and lines[1] * 2 < contrast * .1:
        return min(correlation, 0.0), contrast
    return correlation, contrast


def _settle(gray: np.ndarray, rect: tuple[int, int, int, int], integral: np.ndarray) -> tuple[tuple[int, int, int, int], float, float]:
    """Refine a rectangle, then step off any two-square misalignment.

    A crowded edge or a caption can make a board that is shifted by two
    squares look almost as regular as the real one. The true position has
    the cleanest square colours.
    """
    rect = refine_grid(gray, rect, integral)
    correlation, contrast = grid_quality(gray, rect, integral)
    for _ in range(3):
        x, y, w, h = rect
        best = None
        for dx, dy in ((-2, 0), (2, 0), (0, -2), (0, 2)):
            shifted = refine_grid(gray, (x + round(dx * w / 8), y + round(dy * h / 8), w, h), integral)
            value, other = grid_quality(gray, shifted, integral)
            if value > correlation + .04 and (best is None or value > best[1]):
                best = (shifted, value, other)
        if best is None:
            break
        rect, correlation, contrast = best
    return rect, correlation, contrast


def find_boards(gray: np.ndarray) -> list[tuple[tuple[int, int, int, int], list[tuple[int, int, int, int]]]]:
    """Square-grid rectangle of every printed diagram, with alternates to try.

    The alternate is the dark printed outline when one exists; reading tries
    both because either can be the better crop for a worn scan.
    """
    h, w = gray.shape
    min_side = max(88, w * .08)
    integral = cv2.integral(gray, sdepth=cv2.CV_64F)
    outlined = board_candidates(gray)
    proposals = [(2.0, *box) for box in outlined] + pattern_candidates(gray, min_side)
    accepted = []
    for coarse, x, y, bw, bh in proposals:
        rect, correlation, contrast = _settle(gray, (x, y, bw, bh), integral)
        if correlation < .55 or contrast < 8 or not .9 < rect[2] / rect[3] < 1.1:
            if coarse < 2:
                continue
            # A bordered board already passed the outline checks; keep it.
            rect = (x, y, bw, bh); correlation = .55
        accepted.append((correlation, rect))
    kept = []
    for correlation, rect in sorted(accepted, key=lambda item: item[0], reverse=True):
        if all(_overlap(rect, other) < .3 for other in kept):
            kept.append(rect)
    quality = {rect: correlation for correlation, rect in accepted}
    return [(rect, [box for box in outlined if _overlap(rect, box) > .7 and box != rect], quality[rect])
            for rect in sorted(kept, key=lambda b: (b[1], b[0]))]


def classify(crop: np.ndarray):
    board = cv2.resize(crop, (256, 256), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255
    # Input is a1..h8, whereas image rows run rank 8..1.
    tiles = np.array([board[(7-r)*32:(8-r)*32,f*32:(f+1)*32].ravel() for r in range(8) for f in range(8)], dtype=np.float32)
    probs = session().run(None, {"tiles":tiles})[0].reshape(64,13)
    indexes = probs.argmax(axis=1)
    confidences = probs.max(axis=1)
    image_labels = np.array([LABELS[i] for i in indexes]).reshape(8,8)[::-1].copy()
    # How sure the model is of the piece itself, whichever side it belongs to.
    kinds = np.where(indexes == 0, confidences, (probs[:,1:7] + probs[:,7:13]).max(axis=1))
    return image_labels, confidences, np.minimum(kinds, 1)


def labels_to_fen(labels: np.ndarray, turn="w") -> str:
    rows=[]
    for row in labels:
        result=""; empty=0
        for label in row:
            if label == "1": empty += 1
            else:
                if empty: result += str(empty); empty=0
                result += label
        if empty: result += str(empty)
        rows.append(result)
    return "/".join(rows) + f" {turn} - - 0 1"


def _read_position(gray: np.ndarray, rect, alternates):
    page_h,page_w=gray.shape
    reads=[]
    # Printed border thickness and resampling can shift the apparent grid.
    for base,insets in [(rect,(0,1,2,-1,3))]+[(other,(2,3,1,0,4)) for other in alternates]:
        # The printed outline is only a second opinion for a doubtful reading.
        if base is not rect and reads and max(r[0] for r in reads)>=1.05: break
        x,y,w,h=base
        for inset in insets:
            a,b,c,d=(x+inset,y+inset,w-inset*2,h-inset*2)
            if a<0 or b<0 or a+c>page_w or b+d>page_h or c<32 or d<32: continue
            labels, confidences, kinds=classify(gray[b:b+d,a:a+c])
            kings = np.count_nonzero(labels == "K") == 1 and np.count_nonzero(labels == "k") == 1
            score=float(confidences.mean()) + (.15 if kings else 0)
            reads.append((score,(a,b,c,d),labels,confidences,kinds))
    return max(reads,key=lambda r:r[0]) if reads else None


def facing(labels: np.ndarray) -> str:
    """Guess which side is at the bottom from the pawns and kings.

    Pawns near their own back rank and a king at home each count as evidence.
    Diagrams are taken to show White at the bottom unless that evidence
    clearly says otherwise: a king must be at home the other way round, and
    pawns racing to promote at both ends are not enough on their own.
    """
    ranks={piece:[8-r for r in range(8) for c in range(8) if labels[r,c]==piece] for piece in "PpKk"}
    if len(ranks["K"])!=1 or len(ranks["k"])!=1: return "white"
    white,black,king,other=ranks["P"],ranks["p"],ranks["K"][0],ranks["k"][0]
    if king<=2 or other>=7 or not (king>=7 or other<=2): return "white"
    usual=sum(rank<=3 for rank in white)+sum(rank>=6 for rank in black)
    reversed_=sum(rank>=6 for rank in white)+sum(rank<=3 for rank in black)+(king>=7)+(other<=2)
    return "black" if reversed_-usual>=5 else "white"


def uncertain_squares(confidences: np.ndarray, orientation: str="white", limit: float=.7) -> list[str]:
    """Names of squares whose reading should be checked against the print."""
    # Classifier output runs a1..h8 for a White-side diagram.
    names=[]
    for index in np.flatnonzero(confidences<limit):
        square=int(index) if orientation=="white" else 63-int(index)
        names.append(chess.square_name(square))
    return names


def position_fen(labels: np.ndarray, orientation: str="white", turn: str="w") -> str:
    """FEN for image-ordered labels; a Black-side diagram is read rotated."""
    return labels_to_fen(labels[::-1,::-1] if orientation=="black" else labels,turn)


def stretched_boards(gray: np.ndarray, factor: float, found: list) -> list:
    """Boards that are square only once the page's height is scaled by ``factor``.

    Some books place a square diagram image in a taller or wider box. The
    rectangles returned are in page coordinates, so they are not square.
    """
    height,width=gray.shape
    squashed=cv2.resize(gray,(width,max(8,round(height*factor))),interpolation=cv2.INTER_AREA)
    def back(rect):
        x,y,w,h=rect
        return (x,round(y/factor),w,round(h/factor))
    extra=[]
    for rect,alternates,correlation in find_boards(squashed):
        rect=back(rect)
        if all(_overlap(rect,other[0])<.3 for other in [*found,*extra]):
            extra.append((rect,[back(other) for other in alternates],correlation))
    return extra


def detect_boards(rgb: np.ndarray, diagnostics: dict | None = None, glyphs: dict | None = None, detail=None,
                  stretches: tuple[float, ...] = ()):
    """Read every diagram on a rendered page.

    ``glyphs`` is what the book has taught about its own printing, if anything
    yet. ``detail`` returns a sharper grayscale crop of a page rectangle when
    the source holds more than the page render shows. ``stretches`` lists
    height scalings under which stretched diagram images become square. Each
    result carries its squares (``tiles``) and the tile model's own reading
    (``read``) so the caller can learn from them.
    """
    count,raw=read_page(rgb,detail,stretches)
    return finish_boards(count,raw,diagnostics,glyphs)


def read_page(rgb: np.ndarray, detail=None, stretches: tuple[float, ...] = ()):
    """Find and read every diagram on a page, before the book's glyphs are applied."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    candidates=find_boards(gray)
    for factor in stretches: candidates+=stretched_boards(gray,factor,candidates)
    raw=[]
    for box,alternates,correlation in candidates:
        read=_read_position(gray,box,alternates)
        if read is None: continue
        _,rect,labels,confidences,kinds=read
        x,y,w,h=rect
        sharper=detail(rect) if detail else None
        tiles=book_glyphs.board_tiles(sharper if sharper is not None else gray[y:y+h,x:x+w])
        raw.append({"rect":rect,"labels":labels,"confidences":confidences,"kinds":kinds,"correlation":correlation,"tiles":tiles})
    return len(candidates),raw


def finish_boards(count: int, raw: list[dict], diagnostics: dict | None = None, glyphs: dict | None = None):
    """Apply the book's glyphs to a page reading and decide each board's position."""
    result=[]
    if diagnostics is not None: diagnostics.update(candidateCount=count,unread=[])
    for board in raw:
        rect,labels,confidences,kinds,correlation,tiles=(board[key] for key in ("rect","labels","confidences","kinds","correlation","tiles"))
        learnable={"tiles":tiles,"read":labels}
        if glyphs: labels,confidences=book_glyphs.apply(glyphs,tiles,labels,confidences,kinds)
        kings = np.count_nonzero(labels == "K") == 1 and np.count_nonzero(labels == "k") == 1
        if not kings or confidences.mean() < .75:
            # A clear printed grid that could not be read can still be shown
            # for the reader to correct by hand.
            if diagnostics is not None and correlation>=.8:
                diagnostics["unread"].append({**learnable,"rect":list(rect),"labels":labels,"fen":labels_to_fen(labels),"confidence":float(confidences.min()),"meanConfidence":float(confidences.mean()),"orientation":"white","turnSource":"unknown","needsReview":True,"unread":True,"uncertain":uncertain_squares(confidences)})
            continue
        orientation=facing(labels)
        fen=position_fen(labels,orientation)
        # A checked king can disambiguate the turn; otherwise leave it unknown.
        board=chess.Board(fen)
        turn_source="unknown"
        if board.is_check(): turn_source="check"
        else:
            board.turn=chess.BLACK
            if board.is_check():
                fen=position_fen(labels,orientation,"b"); turn_source="check"
        valid=chess.Board(fen).is_valid()
        result.append({**learnable,"rect":list(rect), "labels":labels, "fen":fen,"confidence":float(confidences.min()),"meanConfidence":float(confidences.mean()),"orientation":orientation,"turnSource":turn_source,"needsReview":bool(confidences.min()<.7 or not valid),"uncertain":uncertain_squares(confidences,orientation)})
    return result


def aligned_template(target: np.ndarray, samples: list[np.ndarray]) -> np.ndarray:
    """Select and phase-align a clean square, especially important for hatching."""
    h,w=target.shape[:2]
    best=None
    # Compare only the tile perimeter, away from the printed piece.
    edge=np.zeros((h,w),np.uint8)
    margin=max(2,round(w*.13))
    edge[:margin]=1; edge[-margin:]=1; edge[:,:margin]=1; edge[:,-margin:]=1
    for sample in samples[:8]:
        sample=cv2.resize(sample,(w,h))
        padded=cv2.copyMakeBorder(sample,3,3,3,3,cv2.BORDER_WRAP)
        # Evaluate all 49 phase offsets in native OpenCV rather than creating
        # and comparing hundreds of NumPy arrays for every printed piece.
        errors=cv2.matchTemplate(padded,target,cv2.TM_SQDIFF,mask=edge)
        _,_,location,_=cv2.minMaxLoc(errors)
        dx,dy=location
        score=float(errors[dy,dx])
        if best is None or score<best[0]: best=(score,padded[dy:dy+h,dx:dx+w].copy())
    return best[1] if best else np.full_like(target,255)


def piece_alpha(tile: np.ndarray, background: np.ndarray) -> np.ndarray:
    """Recover a solid piece silhouette, retaining white interior and black ink.

    Background differences reveal both dark ink and white knockouts in hatch.
    Small closing joins the printed outline; filled contours retain its interior.
    """
    if tile.ndim==3:
        tile=cv2.cvtColor(tile,cv2.COLOR_RGB2GRAY)
        background=cv2.cvtColor(background,cv2.COLOR_RGB2GRAY)
    h,w=tile.shape
    diff=cv2.absdiff(tile,background)
    mask=(diff>70).astype(np.uint8)*255
    margin=max(2,round(w*.09))
    mask[:margin]=0; mask[-margin:]=0; mask[:,:margin]=0; mask[:,-margin:]=0
    # Ink on an empty square is composed of thin diagonal strokes. Differences
    # spanning many neighbours are more likely to be the piece itself.
    mask=cv2.morphologyEx(mask,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
    contours,_=cv2.findContours(mask,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    alpha=np.zeros_like(mask)
    for contour in contours:
        x,y,cw,ch=cv2.boundingRect(contour)
        if cv2.contourArea(contour) < w*h*.014: continue
        if x+cw < w*.25 or x>w*.75 or y+ch<h*.2 or y>h*.9: continue
        cv2.drawContours(alpha,[contour],-1,255,cv2.FILLED)
    # A small expansion retains anti-aliased edges but not a square of hatching.
    return cv2.dilate(alpha,np.ones((2,2),np.uint8))


def recover_art(rgb: np.ndarray, info: dict, destination: Path, prefix: str) -> dict:
    x,y,w,h=info["rect"]
    crop=rgb[y:y+h,x:x+w]
    labels=info["labels"]
    # Normalise to an exact 8-square grid only for movable layers; original
    # remains the exact pixel crop and is displayed before any move/reset.
    size=max(32,round(max(w,h)/8))
    board=cv2.resize(crop,(size*8,size*8),interpolation=cv2.INTER_CUBIC)
    tiles=[[board[r*size:(r+1)*size,c*size:(c+1)*size] for c in range(8)] for r in range(8)]
    empties={p:[tiles[r][c] for r in range(8) for c in range(8) if labels[r,c]=="1" and (r+c)%2==p] for p in (0,1)}
    background=board.copy()
    sprites={}
    scores={}
    for r in range(8):
        for c in range(8):
            label=labels[r,c]
            if label=="1": continue
            tile=tiles[r][c]
            bg=aligned_template(tile,empties[(r+c)%2])
            background[r*size:(r+1)*size,c*size:(c+1)*size]=bg
            alpha=piece_alpha(tile,bg)
            rgba=np.dstack([tile,alpha])
            key=("w" if label.isupper() else "b")+label.upper()
            # A clean light-square example generally makes a better movable cutout.
            quality=float(bg.mean())
            if key not in sprites or quality>scores[key]:
                name=f"{prefix}-{key}.png"
                Image.fromarray(rgba).save(destination/name)
                sprites[key]=name; scores[key]=quality
    original=f"{prefix}-original.png"; bgname=f"{prefix}-background.png"
    Image.fromarray(crop).save(destination/original)
    Image.fromarray(background).save(destination/bgname)
    return {"originalUrl":original,"backgroundUrl":bgname,"sprites":sprites,"scores":scores}
