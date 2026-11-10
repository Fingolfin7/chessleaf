import json
from pathlib import Path
import chess
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
import pytest

from server.ai_provider import create_ai_router, AIProviderError
from server.linked_passages import create_passage_router
import server.linked_passages as passages
import server.selection as selection

FEN=chess.STARTING_FEN.replace("KQkq","-")

@pytest.fixture
def reader(tmp_path):
    book=tmp_path/"book"; (book/"assets").mkdir(parents=True)
    Image.new("RGB",(400,400),"white").save(book/"assets/page-0.png")
    def directory(key):
        from fastapi import HTTPException
        if key != "test": raise HTTPException(404,"Book not found")
        return book
    def page(key,index):
        directory(key)
        if index != 0:
            from fastapi import HTTPException
            raise HTTPException(404,"Page not found")
        return {"width":400,"height":400,"boards":[{"id":"p0-b0","fen":FEN}]}
    app=FastAPI(); app.include_router(create_ai_router(tmp_path)); app.include_router(create_passage_router(tmp_path,directory,page))
    client=TestClient(app,base_url="http://localhost",client=("127.0.0.1",8123))
    token=client.get("/api/ai/session").json()["sessionToken"]
    client.headers["X-Chessleaf-Session"]=token
    return client,book

def body(**changes):
    return {"diagramId":"p0-b0","boardPage":0,"sourcePage":0,"fen":FEN,"rects":[[10,10,200,80]],"text":"1. e4 e5 2. Nf3 (2. Bc4 Nf6) Nc6","mode":"local",**changes}

def model_output():
    return {"transcript":"1. e4 e5", "nodes":[
        {"id":"a","parentId":None,"move":"e4","quote":"e4","isMainline":True},
        {"id":"b","parentId":"a","move":"e5","quote":"e5","isMainline":True}],"unresolved":[]}

def test_local_link_is_bound_persisted_and_save_cannot_inject_tree(reader):
    client,book=reader
    result=client.post("/api/books/test/lines/interpret",json=body()).json()
    assert result["source"]=="local" and len(result["moves"])==4
    assert result["startFen"]==FEN
    assert not result["errors"]
    saved=client.post("/api/books/test/lines",json={"draftId":result["draftId"],"tree":{"moves":[{"uci":"a1a8"}]}})
    assert saved.status_code==200
    assert saved.json()["tree"]["moves"][0]["uci"]=="e2e4"
    assert saved.json()["rects"]==[[10,10,200,80]]
    assert client.get("/api/books/test/lines?sourcePage=0").json()["links"]==[saved.json()]
    assert client.get("/api/books/test/lines?sourcePage=1").json()["links"]==[]
    assert client.post("/api/books/test/lines",json={"draftId":result["draftId"]}).json()==saved.json()
    assert len(json.loads((book/"lines.json").read_text()))==1

def test_first_model_request_sends_crop_directly_without_ocr(reader,monkeypatch):
    client,_=reader
    client.put("/api/ai/settings",json={"provider":"api","model":"gpt-6-luna","apiKey":"test-key"})
    def forbidden(*args): raise AssertionError("OCR must not run before vision")
    monkeypatch.setattr(selection,"_recognize",forbidden)
    received={}
    def model(data,fen,text,images):
        received.update(fen=fen,text=text,images=images); return model_output()
    monkeypatch.setattr(passages,"interpret_selection",model)
    payload=body(mode="model");payload.pop("text")
    result=client.post("/api/books/test/lines/interpret",json=payload)
    assert result.status_code==200, result.text
    assert result.json()["source"]=="api" and result.json()["moves"][0]["uci"]=="e2e4"
    assert received["text"]=="" and len(received["images"])==1
    assert received["images"][0].startswith("data:image/png;base64,")

def test_network_failure_runs_ocr_only_as_backup(reader,monkeypatch):
    client,_=reader
    client.put("/api/ai/settings",json={"provider":"codex","model":"gpt-6-luna"})
    calls=[]
    def offline(*args): calls.append("model");raise AIProviderError("offline","The model is offline.")
    monkeypatch.setattr(passages,"interpret_selection",offline)
    monkeypatch.setattr(selection,"_recognize",lambda *args:(calls.append("ocr") or "1. e4 e5",False))
    payload=body(mode="model");payload.pop("text")
    result=client.post("/api/books/test/lines/interpret",json=payload)
    assert result.status_code==200
    assert calls==["model","ocr"]
    assert result.json()["source"]=="local" and len(result.json()["moves"])==2
    assert "offline" in " ".join(result.json()["warnings"])

def test_unpaired_client_cannot_spend_configured_model_usage(reader,monkeypatch):
    client,_=reader
    monkeypatch.setattr(passages,"interpret_selection",lambda *args:pytest.fail("Unauthorized request reached model"))
    client.headers.clear()
    assert client.post("/api/books/test/lines/interpret",json=body(mode="model")).status_code==403
    assert client.post("/api/books/test/lines/interpret",json=body(mode="local")).status_code==200

@pytest.mark.parametrize("changes",[{"fen":chess.STARTING_FEN},{"fen":"8/8/8/8/8/8/8/K6k w - - 0 1"},{"diagramId":"other"},{"rects":[[-1,0,10,10]]}])
def test_invalid_source_context_cannot_be_attached(reader,changes):
    client,_=reader
    assert client.post("/api/books/test/lines/interpret",json=body(**changes)).status_code in (400,404)

def test_no_verified_moves_cannot_be_saved(reader):
    client,_=reader
    result=client.post("/api/books/test/lines/interpret",json=body(text="Unreadable commentary")).json()
    assert not result["moves"]
    assert client.post("/api/books/test/lines",json={"draftId":result["draftId"]}).status_code==400

def test_bad_model_structure_uses_local_parser_without_inventing_moves(reader,monkeypatch):
    client,_=reader
    client.put("/api/ai/settings",json={"provider":"api","model":"gpt-6-luna","apiKey":"test-key"})
    monkeypatch.setattr(passages,"interpret_selection",lambda *args:{"bogus":"model"})
    result=client.post("/api/books/test/lines/interpret",json=body(mode="model")).json()
    assert result["source"]=="local" and result["moves"][0]["san"]=="e4"
    assert any("could not be validated" in w for w in result["warnings"])
