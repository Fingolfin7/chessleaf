"""Bounded local page crops and optional, strictly local text recognition.

Input rectangles are ``[x, y, width, height]`` in page-image pixels, in the
reader's selection order. Output rectangles use the same form normalized to
0..1, after outward integer rounding to describe the exact image crops.
This module never opens URLs or downloads OCR models.
"""

from __future__ import annotations

import base64
from io import BytesIO
import math
from numbers import Real
from pathlib import Path
import threading

from PIL import Image, UnidentifiedImageError


MAX_REGIONS = 8
MIN_REGION_SIDE = 8
MAX_REGION_PIXELS = 4_000_000
MAX_TOTAL_PIXELS = 8_000_000
MAX_PAGE_PIXELS = 30_000_000
_engine = None
_engine_lock = threading.Lock()
_recognition_lock = threading.Lock()


class LocalOCRUnavailable(RuntimeError):
    """OCR code or its packaged models are absent; image crops still work."""


def _get_ocr_engine():
    global _engine
    with _engine_lock:
        if _engine is not None:
            return _engine
        try:
            import rapidocr_onnxruntime
            from rapidocr_onnxruntime import RapidOCR
        except ImportError as exc:
            raise LocalOCRUnavailable(
                "Local text recognition is unavailable. Install rapidocr-onnxruntime on this computer, or paste the moves into the editable text box."
            ) from exc

        # Pass only existing, explicitly local paths. Do not permit a library
        # downloader to fetch a missing model as an implicit network fallback.
        model_dir = Path(rapidocr_onnxruntime.__file__).resolve().parent / "models"
        paths = {}
        for role in ("det", "cls", "rec"):
            matches = sorted(model_dir.glob(f"*{role}*.onnx"))
            if not matches:
                raise LocalOCRUnavailable(
                    "Local OCR models are missing. Reinstall rapidocr-onnxruntime on this computer, or paste the moves into the editable text box."
                )
            paths[f"{role}_model_path"] = str(matches[0])
        _engine = RapidOCR(**paths)
        return _engine


def _validate_dimensions(width: int, height: int) -> None:
    if (isinstance(width, bool) or isinstance(height, bool)
            or not isinstance(width, int) or not isinstance(height, int)
            or width < MIN_REGION_SIDE or height < MIN_REGION_SIDE
            or width * height > MAX_PAGE_PIXELS):
        raise ValueError("Page dimensions must be positive integers within the image-size limit.")


def _pixel_rectangles(rects: list[list[float]], width: int, height: int) -> list[tuple[int, int, int, int]]:
    _validate_dimensions(width, height)
    if not isinstance(rects, (list, tuple)) or not 1 <= len(rects) <= MAX_REGIONS:
        raise ValueError(f"Select between 1 and {MAX_REGIONS} regions.")
    boxes = []
    total_pixels = 0
    for rect in rects:
        if not isinstance(rect, (list, tuple)) or len(rect) != 4:
            raise ValueError("Each selected region needs x, y, width, and height.")
        try:
            finite = all(not isinstance(value, bool) and isinstance(value, Real)
                         and math.isfinite(value) for value in rect)
        except (OverflowError, TypeError, ValueError):
            finite = False
        if not finite:
            raise ValueError("Selected-region coordinates must be finite numbers.")
        x, y, w, h = rect
        if (x < 0 or y < 0 or w < MIN_REGION_SIDE or h < MIN_REGION_SIDE
                or x + w > width or y + h > height):
            raise ValueError(f"Selected regions must stay within the page and be at least {MIN_REGION_SIDE} pixels wide and high.")
        left, top = math.floor(x), math.floor(y)
        right, bottom = math.ceil(x + w), math.ceil(y + h)
        pixels = (right - left) * (bottom - top)
        if pixels > MAX_REGION_PIXELS:
            raise ValueError("A selected region is too large. Select a shorter passage.")
        total_pixels += pixels
        if total_pixels > MAX_TOTAL_PIXELS:
            raise ValueError("The selected regions are too large together. Select fewer passages.")
        boxes.append((left, top, right, bottom))
    return boxes


def _recognize(png_bytes: bytes) -> tuple[str, bool]:
    engine = _get_ocr_engine()
    # Encoded PNG bytes are supported by both RapidOCR 1.2 and newer releases;
    # the older 1.2 runtime rejects Pillow image objects.
    with _recognition_lock:
        result, _elapsed = engine(png_bytes)
    texts = []
    low_confidence = False
    for row in result or []:
        if len(row) < 3 or not isinstance(row[1], str):
            continue
        text = row[1].strip()
        if not text:
            continue
        texts.append(text)
        try:
            score = float(row[2])
            low_confidence |= not math.isfinite(score) or score < .8
        except (TypeError, ValueError):
            low_confidence = True
    return "\n".join(texts), low_confidence


def crop_selection(
    page_image: Path,
    rects: list[list[float]],
    page_width: int,
    page_height: int,
    *,
    ocr: bool = True,
) -> dict:
    """Return local PNG crops, optional OCR text, and review warnings.

    Invalid selections raise ``ValueError`` before image decoding or OCR.
    OCR failure is nonfatal: crops remain usable and text stays explicitly
    unavailable. No third party receives book content through this function.
    """
    boxes = _pixel_rectangles(rects, page_width, page_height)
    if not isinstance(page_image, Path):
        raise ValueError("The page image must be a local Path.")
    crops = []
    try:
        with Image.open(page_image) as page:
            if page.size != (page_width, page_height):
                raise ValueError("Page dimensions do not match the rendered image. Reload the page and select again.")
            for box in boxes:
                crops.append(page.crop(box).convert("RGB"))
    except (OSError, UnidentifiedImageError, Image.DecompressionBombError) as exc:
        raise ValueError("The local page image could not be opened. Reload the page and select again.") from exc

    images = []
    warnings = []
    passages = []
    ocr_failed = False
    low_confidence = False
    for crop in crops:
        buffer = BytesIO()
        crop.save(buffer, format="PNG")
        images.append("data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"))
        if not ocr or ocr_failed:
            continue
        try:
            text, uncertain = _recognize(buffer.getvalue())
            passages.append(text)
            low_confidence |= uncertain
        except LocalOCRUnavailable as exc:
            warnings.append(str(exc))
            ocr_failed = True
        except Exception:
            warnings.append("Local text recognition failed. The selected images are still available; paste or edit the moves before continuing.")
            ocr_failed = True
    if ocr:
        if ocr_failed:
            # Never present a partial multi-region reading as the entire selection.
            passages = []
        elif not any(passages):
            warnings.append("No text was recognized in the selection. Select a clearer passage or paste the moves into the editable text box.")
        if low_confidence:
            warnings.append("Some selected text was read with low confidence. Check it against the page.")
        warnings.append("Chess figurines and old notation may be misread. Review and edit the recognized text before following the line.")
    return {
        "text": "\n\n".join(text for text in passages if text),
        "images": images,
        "rects": [[left / page_width, top / page_height,
                   (right - left) / page_width, (bottom - top) / page_height]
                  for left, top, right, bottom in boxes],
        "warnings": warnings,
    }


def extract_selection(page_image: Path, rects: list[list[float]], page_width: int, page_height: int) -> dict:
    """Read selected page passages using the local OCR engine when installed."""
    return crop_selection(page_image, rects, page_width, page_height, ocr=True)
