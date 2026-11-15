"""WASM must stream-compile even on Windows with an incorrect registry mapping."""
import mimetypes

from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.static import ReaderStaticFiles


def test_wasm_mime_overrides_host_mapping(tmp_path, monkeypatch):
    mimetypes.init()
    monkeypatch.setitem(mimetypes.types_map, ".wasm", "application/octet-stream")
    engine = tmp_path / "engine" / "stockfish-19.0.1"
    engine.mkdir(parents=True)
    data = b"\x00asm\x01\x00\x00\x00"
    (engine / "stockfish-19-lite-single.wasm").write_bytes(data)
    app = FastAPI()
    app.mount("/", ReaderStaticFiles(directory=tmp_path, html=True))
    client = TestClient(app)
    path = "/engine/stockfish-19.0.1/stockfish-19-lite-single.wasm"
    response = client.get(path)
    assert response.content == data
    assert response.headers["content-type"] == "application/wasm"
    assert client.head(path).headers["content-type"] == "application/wasm"
    assert "cross-origin-opener-policy" not in response.headers
    assert "cross-origin-embedder-policy" not in response.headers
