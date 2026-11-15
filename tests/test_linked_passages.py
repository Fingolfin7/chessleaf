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


KP="4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"

@pytest.fixture
def review_reader(tmp_path):
    """A reader whose diagram can be corrected and whose page may carry book text."""
    book=tmp_path/"book"; (book/"assets").mkdir(parents=True)
    Image.new("RGB",(400,400),"white").save(book/"assets/page-0.png")
    diagram={"id":"p0-b0","fen":KP,"orientation":"white","uncertain":[]}
    layer={"kind":"none","words":[]}
    def directory(key): return book
    def page(key,index): return {"width":400,"height":400,"boards":[dict(diagram)]}
    app=FastAPI(); app.include_router(create_ai_router(tmp_path))
    app.include_router(create_passage_router(tmp_path,directory,page,lambda key,index:layer))
    client=TestClient(app,base_url="http://localhost",client=("127.0.0.1",8123))
    client.headers["X-Chessleaf-Session"]=client.get("/api/ai/session").json()["sessionToken"]
    client.put("/api/ai/settings",json={"provider":"api","model":"gpt-6-luna","apiKey":"test-key"})
    return client,diagram,layer

def misplaced_sideline():
    def n(key,parent,move,main=True): return {"id":key,"parentId":parent,"move":move,"quote":move,"isMainline":main}
    # Black's numbered alternative attached to the diagram, where White moves.
    return {"transcript":"1 e4 Kd7 2 Kd2 Kd6 (1...Ke7 2 Ke2) 3 Kd3","unresolved":[],"nodes":[
        n("a",None,"e4"),n("b","a","Kd7"),n("c","b","Kd2"),n("d","c","Kd6"),n("e","d","Kd3"),
        n("v1",None,"Ke7",False),n("v2","v1","Ke2")]}

def model_read(client,monkeypatch,raw):
    monkeypatch.setattr(passages,"interpret_selection",lambda *args:raw)
    payload={"diagramId":"p0-b0","boardPage":0,"sourcePage":0,"fen":KP,"rects":[[10,10,200,80]],"mode":"model"}
    response=client.post("/api/books/test/lines/interpret",json=payload)
    assert response.status_code==200, response.text
    return response.json()

def no_model(monkeypatch):
    monkeypatch.setattr(passages,"interpret_selection",lambda *args:pytest.fail("A review must not ask the model again"))

def test_suggested_branch_start_must_be_confirmed_before_saving(review_reader,monkeypatch):
    client,_,_=review_reader
    result=model_read(client,monkeypatch,misplaced_sideline())
    branch,=result["branches"]
    assert branch["status"]=="suggested"
    assert [m["placement"] for m in result["moves"][1]["variations"][0]["moves"]]==["suggested","suggested"]
    assert client.post("/api/books/test/lines",json={"draftId":result["draftId"]}).status_code==409
    no_model(monkeypatch)
    current=next(s for s in branch["starts"] if s["current"])
    confirmed=client.post("/api/books/test/lines/revise",json={"draftId":result["draftId"],"branch":branch["id"],"start":current["key"]})
    assert confirmed.status_code==200, confirmed.text
    confirmed=confirmed.json()
    assert confirmed["branches"][0]["status"]=="chosen" and confirmed["draftId"]!=result["draftId"]
    saved=client.post("/api/books/test/lines",json={"draftId":confirmed["draftId"]})
    assert saved.status_code==200
    assert "proposal" not in saved.json() and "proposal" not in client.get("/api/books/test/lines").json()["links"][0]
    # The confirmed start can still be changed again.
    moved=client.post("/api/books/test/lines/revise",json={"draftId":saved.json()["id"],"branch":branch["id"],"start":"m:c"})
    assert moved.status_code==200 and moved.json()["moves"][3]["variations"][0]["moves"][0]["san"]=="Ke7"

def test_a_branch_choice_cannot_fabricate_moves(review_reader,monkeypatch):
    client,_,_=review_reader
    result=model_read(client,monkeypatch,misplaced_sideline())
    no_model(monkeypatch)
    url="/api/books/test/lines/revise"
    for body in ({"branch":"m:v1","start":"m:e"},{"branch":"m:v1","start":"m:invented"},
                 {"branch":"m:invented","start":"root"},{"branch":"m:v1","start":"e2e4"}):
        assert client.post(url,json={"draftId":result["draftId"],**body}).status_code==400
    assert client.post(url,json={"draftId":"x"*30,"branch":"m:v1","start":"m:a"}).status_code==404
    # Extra fields are ignored; every move comes from the stored proposal.
    forged={"draftId":result["draftId"],"branch":"m:v1","start":"m:a","fen":"8/8/8/8/8/8/8/K6k w - - 0 1",
            "tree":{"moves":[{"uci":"a1a8"}]},"moves":["Qh5"],"proposal":{"nodes":[]}}
    revised=client.post(url,json=forged).json()
    def ucis(moves): return [u for m in moves for u in [m["uci"]]+[x for v in m["variations"] for x in ucis(v["moves"])]]
    assert sorted(ucis(revised["moves"]))==sorted(ucis(result["moves"]))
    assert revised["startFen"]==KP

def test_book_text_checks_a_model_reading_without_being_sent(review_reader,monkeypatch):
    client,_,layer=review_reader
    # Prose keeps this text from being read exactly, so the model reads the images.
    words="After 1 e4 Kd7 2 Kd2 Ke6 (but 1...Ke7 2 Ke2 holds) 3 Kd3".split()
    layer.update(kind="book",words=[[20+i,20,24+i,30,word,0,0] for i,word in enumerate(words)])
    sent={}
    def model(data,fen,text,images):
        sent.update(text=text,images=len(images)); return misplaced_sideline()
    monkeypatch.setattr(passages,"interpret_selection",model)
    payload={"diagramId":"p0-b0","boardPage":0,"sourcePage":0,"fen":KP,"rects":[[10,10,200,80]],"mode":"model"}
    result=client.post("/api/books/test/lines/interpret",json=payload).json()
    assert sent=={"text":"","images":1}
    marks={m["san"]:m["printCheck"] for m in result["moves"]}
    assert marks["Kd6"]=="check" and marks["e4"]=="agrees"
    assert result["crossCheck"]["source"]=="book"
    # An unconfirmed move is marked, never removed.
    assert [m["san"] for m in result["moves"]]==["e4","Kd7","Kd2","Kd6","Kd3"]

def test_misread_diagram_gets_a_repair_and_is_checked_again_without_the_model(review_reader,monkeypatch):
    client,diagram,_=review_reader
    misread="4k3/8/8/8/8/8/8/3qK3 w - - 0 1"
    diagram["fen"]=misread
    no_model(monkeypatch)
    payload={"diagramId":"p0-b0","boardPage":0,"sourcePage":0,"fen":misread,"rects":[[10,10,200,80]],
             "text":"1 Qh5+ Kd8 2 Qh8+ Kc7","mode":"local"}
    result=client.post("/api/books/test/lines/interpret",json=payload).json()
    assert result["moves"]==[]
    option,=result["repair"]["options"]
    assert option["square"]=="d1" and "White’s" in option["message"]
    # The reader saves the correction through the diagram route; here the page changes.
    diagram["fen"]="4k3/8/8/8/8/8/8/3QK3 w - - 0 1"
    rechecked=client.post("/api/books/test/lines/revise",json={"draftId":result["draftId"]})
    assert rechecked.status_code==200
    rechecked=rechecked.json()
    assert [m["san"] for m in rechecked["moves"]]==["Qh5+","Kd8","Qh8+","Kc7"]
    assert rechecked["startFen"]==diagram["fen"] and "repair" not in rechecked
    assert any("no model was asked" in w for w in rechecked["warnings"])
    # A branch choice made against the old position is refused.
    assert client.post("/api/books/test/lines/revise",json={"draftId":result["draftId"],"branch":"v1","start":"o1"}).status_code==409
