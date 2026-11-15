"""Local-first reader API. Books and their recovered artwork stay on this server."""
from __future__ import annotations

import hashlib
import json
import os
import re
import copy
import logging
import threading
import time
import uuid
from pathlib import Path

import numpy as np
import pymupdf
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from .frontend import FrontendFiles
from .tls import create_tls_router
from pydantic import BaseModel, Field

from PIL import Image

from .diagrams import apply_corrections, create_diagram_router
from .diagram_ids import identify_diagrams
from .recognition import detect_boards, page_scale, recover_art
from .store import read_json, update_json, write_json
from .textlayer import read_layer

ROOT=Path(__file__).resolve().parents[1]
DATA=Path(os.environ.get("CHESSLEAF_DATA_DIR",str(ROOT/".chessleaf")))
DATA.mkdir(parents=True,exist_ok=True)
MAX_UPLOAD=100*1024*1024
SUPPORTED={".pdf",".epub",".mobi"}
app=FastAPI(title="Chessleaf", docs_url="/api/docs")
_locks:dict[str,threading.Lock]={}
_guard=threading.Lock()
_scans:dict[str,threading.Thread]={}
PIECES=[colour+piece for colour in "wb" for piece in "KQRBNP"]
log=logging.getLogger(__name__)


def book_directory(book_id:str)->Path:
    if not re.fullmatch(r"[a-f0-9]{20}",book_id): raise HTTPException(404,"Book not found")
    directory=DATA/book_id
    if not (directory/"book.json").exists(): raise HTTPException(404,"Book not found")
    return directory


def register(path:Path, original_name:str|None=None, demo=False, uploaded=False):
    digest=hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b""): digest.update(chunk)
    book_id=digest.hexdigest()[:20]
    try:
        # Open validation from bytes. Some MuPDF versions retain a failed-open
        # file handle on Windows, preventing cleanup of an invalid upload.
        with pymupdf.open(stream=path.read_bytes(),filetype=path.suffix[1:]) as document:
            if document.needs_pass: raise HTTPException(400,"This book is password protected. Open an unprotected copy.")
            if not 0<len(document)<=10000: raise HTTPException(400,"This book has no readable pages or is too large.")
            # Reflowable formats receive a stable page layout for anchored diagrams.
            if document.is_reflowable: document.layout(width=672,height=1032,fontsize=13)
            title=(document.metadata or {}).get("title","").strip()
            if not title: title=Path(original_name or path.name).stem.replace("_"," ").replace("-"," ")
            metadata={"id":book_id,"title":title,"pageCount":len(document),"format":path.suffix[1:].upper(),"initialPage":max(0,min(int(os.environ.get("CHESSLEAF_DEMO_PAGE","0")),len(document)-1)) if demo else 0}
    except HTTPException: raise
    except Exception as exc: raise HTTPException(400,"Could not read this book. Choose a PDF, EPUB, or unprotected MOBI file.") from exc
    directory=DATA/book_id
    directory.mkdir(exist_ok=True)
    source=path.resolve()
    previous=read_json(directory/"book.json",{}).get("source")
    if uploaded and previous and Path(previous).is_file() and Path(previous)!=source:
        # The same book was opened before; keep one copy on disk.
        path.unlink(missing_ok=True)
        source=Path(previous)
    record={**metadata,"source":str(source),"opened":time.time()}
    (directory/"book.json").write_text(json.dumps(record),encoding="utf-8")
    scan_artwork(book_id)
    return metadata


@app.get("/api/health")
def health(): return {"status":"ok","app":"Chessleaf"}


@app.get("/api/book")
def demo_book():
    source=os.environ.get("CHESSLEAF_DEMO_BOOK")
    if not source: return None
    path=Path(source)
    if not path.is_file(): raise HTTPException(404,"The configured demo book is unavailable. Open a book to begin.")
    return register(path,demo=True)


@app.post("/api/books")
async def upload_book(file:UploadFile=File(...)):
    name=file.filename or "book.pdf"
    suffix=Path(name).suffix.lower()
    if suffix not in SUPPORTED: raise HTTPException(400,"Choose a PDF, EPUB, or MOBI file.")
    uploads=DATA/"uploads"
    uploads.mkdir(exist_ok=True)
    path=uploads/(uuid.uuid4().hex+suffix)
    total=0
    try:
        with path.open("wb") as stream:
            while chunk:=await file.read(1024*1024):
                total+=len(chunk)
                if total>MAX_UPLOAD: raise HTTPException(413,"Choose a book smaller than 100 MB.")
                stream.write(chunk)
        if total==0: raise HTTPException(400,"This file is empty. Choose another book.")
        result=register(path,original_name=name,uploaded=True)
        return result
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()


@app.get("/api/books")
def list_books():
    """Books opened before, most recent first, so none needs uploading twice."""
    books=[]
    for record_path in DATA.glob("*/book.json"):
        record=read_json(record_path,None)
        if not isinstance(record,dict) or not re.fullmatch(r"[a-f0-9]{20}",str(record.get("id",""))): continue
        if not Path(record.get("source","")).is_file(): continue
        books.append({key:value for key,value in record.items() if key!="source"})
    books.sort(key=lambda book:book.get("opened",0),reverse=True)
    return {"books":books}


@app.get("/api/books/{book_id}")
def book_metadata(book_id:str):
    path=book_directory(book_id)/"book.json"
    record=update_json(path,{},lambda data:{**data,"opened":time.time()})
    scan_artwork(book_id)
    return {key:value for key,value in record.items() if key!="source"}


def book_artwork(directory:Path)->dict:
    """Best recovered cutout of each piece seen anywhere in this book."""
    return read_json(directory/"sprites.json",{"pieces":{},"scanned":False})


def remember_artwork(directory:Path,recovered:list[dict]):
    def merge(pool):
        pool.setdefault("pieces",{})
        for art in recovered:
            for key,name in art["sprites"].items():
                score=art["scores"].get(key,0)
                if key not in pool["pieces"] or score>pool["pieces"][key]["score"]:
                    pool["pieces"][key]={"file":name,"score":score}
        return pool
    if recovered: update_json(directory/"sprites.json",{"pieces":{},"scanned":False},merge)


def scan_artwork(book_id:str,limit:int=80):
    """Read pages in the background until every piece has book artwork.

    A diagram rarely shows all twelve pieces. Sampling the book once means a
    promotion or an edited square can always use the printing of that book.
    """
    directory=DATA/book_id
    if os.environ.get("CHESSLEAF_ART_SCAN")=="0": return
    with _guard:
        running=_scans.get(book_id)
        if running and running.is_alive(): return
        pool=book_artwork(directory)
        if pool.get("scanned") or all(key in pool.get("pieces",{}) for key in PIECES): return
        def work():
            try:
                count=read_json(directory/"book.json",{}).get("pageCount",0)
                seen=set()
                for step in range(min(limit,count)):
                    # Spread samples across the whole book rather than its front matter.
                    index=int(((step+1)*0.6180339887)%1*count)
                    if index in seen: continue
                    seen.add(index)
                    try: process_page(book_id,index)
                    except HTTPException: continue
                    if all(key in book_artwork(directory).get("pieces",{}) for key in PIECES): break
                    time.sleep(.05)
                update_json(directory/"sprites.json",{"pieces":{}},lambda pool:{**pool,"scanned":True})
            except Exception:
                log.exception("Artwork scan failed for %s",book_id)
        thread=threading.Thread(target=work,name=f"artwork-{book_id}",daemon=True)
        _scans[book_id]=thread
        thread.start()


@app.get("/api/books/{book_id}/artwork")
def artwork_status(book_id:str):
    directory=book_directory(book_id)
    pool=book_artwork(directory)
    found=[key for key in PIECES if key in pool.get("pieces",{})]
    running=_scans.get(book_id)
    return {"pieces":found,"missing":[key for key in PIECES if key not in found],"scanning":bool(running and running.is_alive())}


def process_page(book_id:str,index:int):
    directory=book_directory(book_id)
    record=json.loads((directory/"book.json").read_text(encoding="utf-8"))
    if not 0<=index<record["pageCount"]: raise HTTPException(404,"Page not found")
    assets=directory/"assets"
    assets.mkdir(exist_ok=True)
    cached=directory/f"page-{index}-v4.json"
    with _guard: lock=_locks.setdefault(f"{book_id}:{index}",threading.Lock())
    with lock:
        if cached.exists(): return json.loads(cached.read_text(encoding="utf-8"))
        try:
            with pymupdf.open(record["source"]) as document:
                if document.is_reflowable: document.layout(width=672,height=1032,fontsize=13)
                page=document[index]
                scale=page_scale(page.rect.width,page.rect.height)
                pix=page.get_pixmap(matrix=pymupdf.Matrix(scale,scale),colorspace=pymupdf.csRGB,alpha=False)
                rgb=np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width,3)
                image_name=f"page-{index}.png"
                pix.save(assets/image_name)
                text=page.get_text()
                layer=read_layer(page,scale)
        except Exception as exc: raise HTTPException(400,"This page could not be rendered. Try another page or book.") from exc
        prefix=f"/api/books/{book_id}/assets/"
        boards=[]; warnings=[]
        try:
            diagnostics={}
            detected=detect_boards(rgb,diagnostics)
            unread=diagnostics.get("unread",[])
            identify_diagrams(directory,index,[*detected,*unread],pix.width,pix.height)
            missed=diagnostics.get("candidateCount",0)-len(detected)-len(unread)
            if missed>0:
                warnings.append(f"{missed} possible diagram{'s' if missed!=1 else ''} could not be read confidently and {'are' if missed!=1 else 'is'} not playable yet.")
            confident=[]
            for board in detected:
                art=recover_art(rgb,board,assets,f"{board['id']}-v4")
                board["rows"]=["".join(row) for row in board.pop("labels")]
                if not board["needsReview"]: confident.append(art)
                board.update({"originalUrl":prefix+art["originalUrl"],"backgroundUrl":prefix+art["backgroundUrl"],"sprites":{key:prefix+filename for key,filename in art["sprites"].items()}})
                board["warnings"]=["White is assumed to move; change the turn if the book says otherwise."] if board["turnSource"]=="unknown" else []
                board["warnings"].append("Castling and en passant are not inferred from a diagram. Board orientation assumes White at the bottom.")
                if board["needsReview"]: board["warnings"].append("Some pieces are uncertain. Check the position before playing.")
                boards.append(board)
            # A clear board that could not be read is shown so it can be set by hand.
            for board in unread:
                x,y,w,h=board["rect"]
                name=f"{board['id']}-v4-original.png"
                Image.fromarray(rgb[y:y+h,x:x+w]).save(assets/name)
                board.update({"rows":["".join(row) for row in board.pop("labels")],"originalUrl":prefix+name,"backgroundUrl":prefix+name,"sprites":{},
                              "warnings":["This diagram could not be read. Set the pieces with Correct position to play it."]})
                boards.append(board)
            # All diagrams on the page share a style in most books. Reuse those
            # glyphs for promotions and pieces absent from one starting diagram.
            page_sprites={key:url for board in boards for key,url in board["sprites"].items()}
            for board in boards:
                if not board.get("unread"): board["sprites"]={**page_sprites,**board["sprites"]}
            # Only confident readings teach the book-wide set of pieces.
            remember_artwork(directory,confident)
        except Exception as exc:
            # A missing model must never prevent opening/reading the book.
            warnings.append("Diagrams could not be read on this page. You can still read the page.")
            log.exception("Diagram recognition failed on page %s",index)
        # Word positions are kept apart from the page record sent to the reader.
        write_json(directory/f"page-{index}-text.json",layer)
        result={"index":index,"width":pix.width,"height":pix.height,"imageUrl":prefix+image_name,"boards":boards,"warnings":warnings,"text":text,"hasText":bool(text.strip()),"textLayer":layer["kind"]}
        write_json(cached,result)
        return result


def page_view(book_id:str,index:int):
    """A recognised page with everything remembered about the book applied."""
    directory=book_directory(book_id)
    page=copy.deepcopy(process_page(book_id,index))
    prefix=f"/api/books/{book_id}/assets/"
    shared={key:prefix+entry["file"] for key,entry in book_artwork(directory).get("pieces",{}).items()}
    return apply_corrections(directory,prefix,page,shared)


def page_text(book_id:str,index:int)->dict:
    """The book's own words on a page, with positions, once it has been read."""
    process_page(book_id,index)
    return read_json(book_directory(book_id)/f"page-{index}-text.json",{"kind":"none","words":[]})


@app.get("/api/books/{book_id}/pages/{index}")
def get_page(book_id:str,index:int): return page_view(book_id,index)


@app.get("/api/books/{book_id}/assets/{filename}")
def asset(book_id:str,filename:str):
    directory=book_directory(book_id)
    if not re.fullmatch(r"[a-zA-Z0-9_-]+\.png",filename): raise HTTPException(404,"Image not found")
    path=directory/"assets"/filename
    if not path.is_file(): raise HTTPException(404,"Image not found")
    return FileResponse(path,media_type="image/png",headers={"Cache-Control":"private, max-age=86400"})


class NotationRequest(BaseModel):
    text:str=Field(max_length=20000)
    fen:str=Field(default="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",max_length=200)


@app.post("/api/notation")
def parse_notation(request:NotationRequest):
    from .notation import parse_line
    try: return parse_line(request.text,request.fen)
    except ValueError as exc: raise HTTPException(400,str(exc)) from exc


from .ai_provider import create_ai_router
from .linked_passages import create_passage_router
app.include_router(create_ai_router(DATA))
app.include_router(create_passage_router(DATA, book_directory, page_view, page_text))
app.include_router(create_diagram_router(book_directory, process_page, page_view, remember_artwork))
app.include_router(create_tls_router(DATA))

# Register API first; the Vite build provides the installable browser frontend.
if (ROOT/"dist").is_dir():
    app.mount("/",FrontendFiles(directory=ROOT/"dist",html=True),name="frontend")
