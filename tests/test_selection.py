import base64
from io import BytesIO
import sys
from types import ModuleType

import pytest
from PIL import Image

from server import selection


@pytest.fixture
def page(tmp_path):
    path = tmp_path / "page.png"
    image = Image.new("RGB", (200, 160), "white")
    image.paste("red", (0, 0, 100, 80))
    image.paste("blue", (100, 80, 200, 160))
    image.save(path)
    return path


def decode_image(data_url):
    assert data_url.startswith("data:image/png;base64,")
    return Image.open(BytesIO(base64.b64decode(data_url.split(",", 1)[1])))


def test_crops_preserve_user_order_and_normalize_exact_rectangles(page, monkeypatch):
    def no_ocr():
        pytest.fail("Image-only mode must not initialize OCR")
    monkeypatch.setattr(selection, "_get_ocr_engine", no_ocr)
    result = selection.crop_selection(page, [[100, 80, 100, 80], [0, 0, 40, 40]], 200, 160, ocr=False)
    assert result["text"] == ""
    assert result["warnings"] == []
    assert result["rects"] == [[.5, .5, .5, .5], [0, 0, .2, .25]]
    first, second = [decode_image(data) for data in result["images"]]
    assert first.size == (100, 80)
    assert first.getpixel((0, 0)) == (0, 0, 255)
    assert second.getpixel((0, 0)) == (255, 0, 0)


def test_fractional_bounds_round_outward(page):
    result = selection.crop_selection(page, [[1.2, 2.3, 8.2, 9.1]], 200, 160, ocr=False)
    assert decode_image(result["images"][0]).size == (9, 10)
    assert result["rects"] == [[1/200, 2/160, 9/200, 10/160]]


def test_mock_ocr_concatenates_passages_in_selection_order(page, monkeypatch):
    calls = []
    def engine(crop):
        assert isinstance(crop, bytes)
        calls.append(Image.open(BytesIO(crop)).getpixel((0, 0)))
        return [[[], f"passage {len(calls)}", .97]], [.1, .1, .1]
    monkeypatch.setattr(selection, "_get_ocr_engine", lambda: engine)
    result = selection.extract_selection(page, [[100, 80, 40, 40], [0, 0, 40, 40]], 200, 160)
    assert calls == [(0, 0, 255), (255, 0, 0)]
    assert result["text"] == "passage 1\n\npassage 2"
    assert any("figurines" in warning for warning in result["warnings"])


def test_ocr_unavailable_keeps_crops_and_explicit_warning(page, monkeypatch):
    def unavailable():
        raise selection.LocalOCRUnavailable("Install local OCR, or paste the text.")
    monkeypatch.setattr(selection, "_get_ocr_engine", unavailable)
    result = selection.extract_selection(page, [[0, 0, 40, 40]], 200, 160)
    assert result["text"] == ""
    assert len(result["images"]) == 1
    assert any("Install local OCR" in warning for warning in result["warnings"])


def test_ocr_failure_does_not_present_partial_selection(page, monkeypatch):
    calls = 0
    def engine(crop):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("bad runtime")
        return [[[], "partial", .95]], None
    monkeypatch.setattr(selection, "_get_ocr_engine", lambda: engine)
    result = selection.extract_selection(page, [[0, 0, 40, 40], [50, 0, 40, 40]], 200, 160)
    assert result["text"] == ""
    assert len(result["images"]) == 2
    assert any("failed" in warning for warning in result["warnings"])


def test_empty_and_low_confidence_ocr_are_explicit(page, monkeypatch):
    monkeypatch.setattr(selection, "_get_ocr_engine", lambda: lambda _: (None, None))
    result = selection.extract_selection(page, [[0, 0, 40, 40]], 200, 160)
    assert any("No text" in warning for warning in result["warnings"])
    monkeypatch.setattr(selection, "_get_ocr_engine", lambda: lambda _: ([[[], "1. Kf2", .4]], None))
    result = selection.extract_selection(page, [[0, 0, 40, 40]], 200, 160)
    assert result["text"] == "1. Kf2"
    assert any("low confidence" in warning for warning in result["warnings"])


@pytest.mark.parametrize("rects", [
    [], [[0, 0, 10, 10]] * 9, [[1, 2, 3]], [[0, 0, 1, 1]],
    [[-1, 0, 10, 10]], [[0, -1, 10, 10]], [[190, 0, 11, 10]],
    [[0, 150, 10, 11]], [[float("nan"), 0, 10, 10]],
    [[0, 0, float("inf"), 10]], [[False, 0, 10, 10]], [["0", 0, 10, 10]],
    [[10**1000, 0, 10, 10]],
])
def test_invalid_rectangles_rejected_before_ocr(page, monkeypatch, rects):
    monkeypatch.setattr(selection, "_get_ocr_engine", lambda: pytest.fail("Invalid rectangle reached OCR"))
    with pytest.raises(ValueError):
        selection.extract_selection(page, rects, 200, 160)


def test_wrong_page_size_and_nonlocal_path_are_rejected(page):
    with pytest.raises(ValueError, match="do not match"):
        selection.crop_selection(page, [[0, 0, 40, 40]], 201, 160, ocr=False)
    with pytest.raises(ValueError, match="local Path"):
        selection.crop_selection("https://example.com/page.png", [[0, 0, 40, 40]], 200, 160, ocr=False)


def test_image_dimensions_and_crop_area_limits(tmp_path):
    path = tmp_path / "large.png"
    Image.new("RGB", (3000, 3000), "white").save(path)
    with pytest.raises(ValueError, match="too large"):
        selection.crop_selection(path, [[0, 0, 2100, 2100]], 3000, 3000, ocr=False)
    with pytest.raises(ValueError, match="together"):
        selection.crop_selection(path, [[0, 0, 2000, 2000]] * 3, 3000, 3000, ocr=False)
    with pytest.raises(ValueError, match="dimensions"):
        selection.crop_selection(path, [[0, 0, 10, 10]], 10000, 10000, ocr=False)


def test_unreadable_image_returns_actionable_error(tmp_path):
    path = tmp_path / "not-image.png"
    path.write_bytes(b"not an image")
    with pytest.raises(ValueError, match="could not be opened"):
        selection.crop_selection(path, [[0, 0, 10, 10]], 200, 160, ocr=False)


def test_optional_dependency_missing_returns_instructions(page, monkeypatch):
    monkeypatch.setattr(selection, "_engine", None)
    monkeypatch.setitem(sys.modules, "rapidocr_onnxruntime", None)
    result = selection.extract_selection(page, [[0, 0, 40, 40]], 200, 160)
    assert result["text"] == ""
    assert any("Install rapidocr-onnxruntime" in warning for warning in result["warnings"])


def test_missing_packaged_models_never_initialize_downloader(page, monkeypatch, tmp_path):
    module = ModuleType("rapidocr_onnxruntime")
    module.__file__ = str(tmp_path / "__init__.py")
    module.RapidOCR = lambda **kwargs: pytest.fail("OCR initialized without local model files")
    monkeypatch.setitem(sys.modules, "rapidocr_onnxruntime", module)
    monkeypatch.setattr(selection, "_engine", None)
    result = selection.extract_selection(page, [[0, 0, 40, 40]], 200, 160)
    assert result["text"] == ""
    assert any("models are missing" in warning for warning in result["warnings"])
