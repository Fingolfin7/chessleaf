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

ROOT = Path(__file__).resolve().parents[1]
LABELS = "1KQRBNPkqrbnp"


@lru_cache(maxsize=1)
def session():
    candidates = [ROOT / "server/models/chess-tiles-v2.onnx", ROOT / "node_modules/@scoriiu/fenshot/model/chess-tiles-v2.onnx"]
    model = next((p for p in candidates if p.exists()), None)
    if model is None:
        raise RuntimeError("Diagram recognition model is missing. Run npm install first.")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    return ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])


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


def classify(crop: np.ndarray):
    board = cv2.resize(crop, (256, 256), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255
    # Input is a1..h8, whereas image rows run rank 8..1.
    tiles = np.array([board[(7-r)*32:(8-r)*32,f*32:(f+1)*32].ravel() for r in range(8) for f in range(8)], dtype=np.float32)
    probs = session().run(None, {"tiles":tiles})[0].reshape(64,13)
    indexes = probs.argmax(axis=1)
    confidences = probs.max(axis=1)
    image_labels = np.array([LABELS[i] for i in indexes]).reshape(8,8)[::-1].copy()
    return image_labels, confidences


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


def detect_boards(rgb: np.ndarray, diagnostics: dict | None = None):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    result=[]
    candidates=board_candidates(gray)
    if diagnostics is not None: diagnostics["candidateCount"]=len(candidates)
    for box in candidates:
        x,y,w,h = box
        reads=[]
        # Printed border thickness and resampling can shift the apparent grid.
        for inset in (2,3,1,0,4):
            rect=(x+inset,y+inset,w-inset*2,h-inset*2)
            a,b,c,d=rect
            labels, confidences=classify(gray[b:b+d,a:a+c])
            kings = np.count_nonzero(labels == "K") == 1 and np.count_nonzero(labels == "k") == 1
            score=float(confidences.mean()) + (.15 if kings else 0)
            reads.append((score,rect,labels,confidences,kings))
        _,rect,labels,confidences,kings=max(reads,key=lambda r:r[0])
        if not kings or confidences.mean() < .75:
            continue
        fen=labels_to_fen(labels)
        # A checked king can disambiguate the turn; otherwise leave it unknown.
        board=chess.Board(fen)
        turn_source="unknown"
        if board.is_check(): turn_source="check"
        else:
            board.turn=chess.BLACK
            if board.is_check():
                fen=labels_to_fen(labels,"b"); turn_source="check"
        valid=chess.Board(fen).is_valid()
        result.append({"rect":list(rect), "labels":labels, "fen":fen,"confidence":float(confidences.min()),"meanConfidence":float(confidences.mean()),"orientation":"white","turnSource":turn_source,"needsReview":bool(confidences.min()<.7 or not valid)})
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
    return {"originalUrl":original,"backgroundUrl":bgname,"sprites":sprites}
