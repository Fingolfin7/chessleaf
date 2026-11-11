"""The text a book already carries, positioned on the rendered page.

A born-digital book holds its real words, which read exactly and offline.
A scan may also hold text, but that text was produced by someone's OCR and
is no better than ours, so it is recognised as such and never trusted.
"""
from __future__ import annotations

import re

import pymupdf

# ChessBase figurine fonts (used by Everyman and others) place the pieces at
# these private-use code points, in this order.
_FIGURINES = str.maketrans({"": "K", "": "Q", "": "R", "": "B", "": "N"})
# What chess figurines usually become when a scan is OCRed as plain text.
_OCR_FIGURINES = re.compile(r"lt[:;]|l[:;]t|'i[if]'|'it>|'[iI][tf]>?|\.i\.|ttJ|[tl]Ll|c!Ll|ti[:;]J|\.l:")
_OCR_FONT = re.compile(r"Fd\d+|HiddenHorzOCR|GlyphLessFont", re.I)
_PRIVATE = re.compile(r"[-�]")


def read_layer(page: pymupdf.Page, scale: float) -> dict:
    """Words of a page in image pixels, and whether they can be trusted.

    ``kind`` is "book" for real text, "ocr" for a scan's recognised text or
    text whose chess symbols did not survive, and "none" without text.
    """
    words = []
    for x0, y0, x1, y1, text, block, line, _ in page.get_text("words"):
        words.append([round(x0 * scale, 1), round(y0 * scale, 1), round(x1 * scale, 1), round(y1 * scale, 1),
                      text.translate(_FIGURINES), block, line])
    if not words:
        return {"kind": "none", "words": []}
    joined = " ".join(word[4] for word in words)
    hidden = total = from_ocr = 0
    try:
        for span in page.get_texttrace():
            count = len(span.get("chars", ()))
            total += count
            # Render mode 3 is invisible text laid over a picture of the page.
            hidden += count if span.get("type") == 3 else 0
            from_ocr += count if _OCR_FONT.fullmatch(str(span.get("font", ""))) else 0
    except Exception:
        total = 0
    area = page.rect.width * page.rect.height or 1
    covered = 0.0
    try:
        for info in page.get_image_info():
            box = pymupdf.Rect(info["bbox"]) & page.rect
            covered = max(covered, box.width * box.height / area)
    except Exception:
        pass
    recognised = (
        (total and (hidden > total * .5 or from_ocr > total * .5))
        or covered > .85
        or len(_OCR_FIGURINES.findall(joined)) >= 2
        or len(_PRIVATE.findall(joined)) >= 2
    )
    return {"kind": "ocr" if recognised else "book", "words": words}


def words_in(words: list[list], rects: list[list[float]]) -> str:
    """Text inside each selected rectangle, in the reader's selection order."""
    passages = []
    for x, y, w, h in rects:
        lines: dict[tuple, list] = {}
        for x0, y0, x1, y1, text, block, line in words:
            if x <= (x0 + x1) / 2 <= x + w and y <= (y0 + y1) / 2 <= y + h:
                lines.setdefault((block, line), []).append((x0, text))
        ordered = [" ".join(text for _, text in sorted(parts)) for _, parts in sorted(lines.items())]
        if ordered:
            passages.append("\n".join(ordered))
    return "\n\n".join(passages)
