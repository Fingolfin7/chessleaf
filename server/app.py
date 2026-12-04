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
from starlette.concurrency import run_in_threadpool
from .tls import create_tls_router
from pydantic import BaseModel, Field

from PIL import Image

from . import glyphs
from .diagrams import apply_corrections, create_diagram_router
from .diagram_ids import identify_diagrams
from .recognition import detect_boards, page_scale, recover_art
from .store import read_json, update_json, write_json
from .static import ReaderStaticFiles
from .textlayer import read_layer
from . import cloud, accounts
from .hosting import install_hosting
from .library_context import current_root
from contextvars import copy_context
from contextlib import contextmanager

ROOT=Path(__file__).resolve().parents[1]
DATA=Path(os.environ.get("CHESSLEAF_DATA_DIR",str(ROOT/".chessleaf")))
DATA.mkdir(parents=True,exist_ok=True)
cloud.configure(DATA)
MAX_UPLOAD=100*1024*1024
SUPPORTED={".pdf",".epub",".mobi"}
app=FastAPI(title="Chessleaf", docs_url="/api/docs")
install_hosting(app, lambda: DATA)
_locks:dict[str,threading.Lock]={}
_guard=threading.Lock()
_render_lock=threading.Semaphore(1 if cloud.hosted() else 4)
_scans:dict[str,threading.Thread]={}
PIECES=[colour+piece for colour in "wb" for piece in "KQRBNP"]
# Diagrams sampled before deciding how a book prints White and Black.
GLYPH_BOARDS=32
_glyphs:dict[str,tuple[int,dict]]={}
# Pages someone is waiting for, and when the last such request arrived. The
# background artwork scan steps aside for them so turning pages stays quick.
_readers=0
_reader_seen=0.0


@contextmanager
def reading():
    """Mark a request the reader is waiting on."""
    global _readers,_reader_seen
    with _guard: _readers+=1; _reader_seen=time.monotonic()
    try: yield
    finally:
        with _guard: _readers-=1; _reader_seen=time.monotonic()


def yield_to_reader(limit:float=30):
    """Wait while pages are being turned, so background work never delays them."""
    end=time.monotonic()+limit
    while time.monotonic()<end:
        with _guard: busy=_readers>0 or time.monotonic()-_reader_seen<1.5
        if not busy: return
        time.sleep(.1)


@contextmanager
def rendering():
    with _render_lock:
        try:
            yield
        finally:
            if cloud.hosted():
                # Large embedded images can leave MuPDF's native cache full.
                pymupdf.TOOLS.store_shrink(100)


def data_directory() -> Path:
    return current_root(DATA)
log=logging.getLogger(__name__)


def book_directory(book_id:str)->Path:
    if not re.fullmatch(r"[a-f0-9]{20}",book_id): raise HTTPException(404,"Book not found")
    directory=data_directory()/book_id
    if not (directory/"book.json").exists(): raise HTTPException(404,"Book not found")
    return directory


def register(path:Path, original_name:str|None=None, demo=False, uploaded=False):
    digest=hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b""): digest.update(chunk)
    book_id=digest.hexdigest()[:20]
    try:
        # Some Windows versions of MuPDF retain a failed-open file handle.
        # Elsewhere, open the path to avoid copying large uploads into memory.
        with rendering():
            document = (
                pymupdf.open(stream=path.read_bytes(), filetype=path.suffix[1:])
                if os.name == "nt" else pymupdf.open(path)
            )
            with document:
                if document.needs_pass: raise HTTPException(400,"This book is password protected. Open an unprotected copy.")
                if not 0<len(document)<=10000: raise HTTPException(400,"This book has no readable pages or is too large.")
                # Reflowable formats receive a stable page layout for anchored diagrams.
                if document.is_reflowable: document.layout(width=672,height=1032,fontsize=13)
                title=(document.metadata or {}).get("title","").strip()
                if not title: title=Path(original_name or path.name).stem.replace("_"," ").replace("-"," ")
                metadata={"id":book_id,"title":title,"pageCount":len(document),"format":path.suffix[1:].upper(),"initialPage":max(0,min(int(os.environ.get("CHESSLEAF_DEMO_PAGE","0")),len(document)-1)) if demo else 0}
    except HTTPException: raise
    except Exception as exc: raise HTTPException(400,"Could not read this book. Choose a PDF, EPUB, or unprotected MOBI file.") from exc
    directory=data_directory()/book_id
    directory.mkdir(exist_ok=True)
    source=path.resolve()
    previous=read_json(directory/"book.json",{}).get("source")
    if uploaded and previous and cloud.restore_file(Path(previous)) and Path(previous)!=source:
        # The same book was opened before; keep one copy on disk.
        path.unlink(missing_ok=True)
        source=Path(previous)
    if uploaded: cloud.persist_file(source)
    record={**metadata,"source":str(source),"opened":time.time()}
    write_json(directory/"book.json",record)
    scan_artwork(book_id)
    return metadata


@app.get("/api/health")
async def health():
    # The render queue can fill the thread pool. This probe needs only the event loop.
    return {"status":"ok","app":"Chessleaf"}


@app.get("/api/book")
def demo_book():
    source=None if accounts.enabled() else os.environ.get("CHESSLEAF_DEMO_BOOK")
    if not source:
        books=list_books()["books"] if cloud.hosted() or accounts.enabled() else []
        return books[0] if books else None
    path=Path(source)
    if not path.is_file(): raise HTTPException(404,"The configured demo book is unavailable. Open a book to begin.")
    return register(path,demo=True)


@app.post("/api/books")
async def upload_book(file:UploadFile=File(...)):
    name=file.filename or "book.pdf"
    suffix=Path(name).suffix.lower()
    if suffix not in SUPPORTED: raise HTTPException(400,"Choose a PDF, EPUB, or MOBI file.")
    uploads=data_directory()/"uploads"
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
        return await run_in_threadpool(register,path,original_name=name,uploaded=True)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()


@app.get("/api/books")
def list_books():
    """Books opened before, most recent first, so none needs uploading twice."""
    books=[]
    for record_path in data_directory().glob("*/book.json"):
        record=read_json(record_path,None)
        if not isinstance(record,dict) or not re.fullmatch(r"[a-f0-9]{20}",str(record.get("id",""))): continue
        if not cloud.hosted() and not Path(record.get("source","")).is_file(): continue
        progress=read_json(record_path.parent/"progress.json",{})
        if "page" in progress: record["initialPage"]=progress["page"]
        books.append({key:value for key,value in record.items() if key!="source"})
    books.sort(key=lambda book:book.get("opened",0),reverse=True)
    return {"books":books}


@app.get("/api/books/{book_id}")
def book_metadata(book_id:str):
    path=book_directory(book_id)/"book.json"
    record=update_json(path,{},lambda data:{**data,"opened":time.time()})
    progress=read_json(path.parent/"progress.json",{})
    if "page" in progress: record["initialPage"]=progress["page"]
    scan_artwork(book_id)
    return {key:value for key,value in record.items() if key!="source"}


class ReadingProgress(BaseModel):
    page:int=Field(ge=0,le=10000)


@app.put("/api/books/{book_id}/progress")
def save_progress(book_id:str,body:ReadingProgress):
    directory=book_directory(book_id)
    record=read_json(directory/"book.json",{})
    if body.page>=record["pageCount"]: raise HTTPException(400,"Page not found")
    progress={"page":body.page,"updated":time.time()}
    write_json(directory/"progress.json",progress)
    return progress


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


def book_glyphs(directory:Path)->tuple[int,dict]:
    """What the book has taught about its own printing, and which lesson this is.

    Generation 0 means nothing has been learned, or that the tile model
    already reads this book's pieces as well as its glyphs would.
    """
    generation=read_json(directory/"glyphs.json",{}).get("generation",0)
    if not generation: return 0,{}
    with _guard: held=_glyphs.get(str(directory))
    if held is None or held[0]!=generation:
        held=(generation,glyphs.load(directory/"glyphs.npz"))
        with _guard: _glyphs[str(directory)]=held
    return held if held[1] else (0,{})


def scan_artwork(book_id:str,limit:int=80):
    """Read pages in the background to learn how this book prints its pieces.

    A diagram rarely shows all twelve pieces. Sampling the book once means a
    promotion or an edited square can always use the printing of that book,
    and that a font the tile model misreads is recognised from its own glyphs.
    """
    directory=data_directory()/book_id
    limit=min(limit,int(os.environ.get("CHESSLEAF_ART_SCAN_LIMIT","80")))
    if os.environ.get("CHESSLEAF_ART_SCAN")=="0": return
    with _guard:
        running=_scans.get(str(directory))
        if running and running.is_alive(): return
        pool=book_artwork(directory)
        # A book taught by an earlier version of the learner is taught again.
        learned=read_json(directory/"glyphs.json",{}).get("learner")==glyphs.VERSION
        if learned and (pool.get("scanned") or all(key in pool.get("pieces",{}) for key in PIECES)): return
        def complete(): return all(key in book_artwork(directory).get("pieces",{}) for key in PIECES)
        def work():
            try:
                count=read_json(directory/"book.json",{}).get("pageCount",0)
                # Spread samples across the whole book rather than its front matter.
                order=list(dict.fromkeys(int(((step+1)*0.6180339887)%1*count) for step in range(min(limit,count))))
                sampled=[]
                samples=None if learned else []
                for index in order:
                    sampled.append(index)
                    yield_to_reader()
                    try: process_page(book_id,index,samples)
                    except HTTPException: continue
                    if complete() and (samples is None or len(samples)>=GLYPH_BOARDS): break
                if samples is not None:
                    model=glyphs.learn(samples) if len(samples)>=6 else {}
                    # Generation numbers are never reused, so no page cached under
                    # an earlier lesson can pass for one read under this one.
                    before=read_json(directory/"glyphs.json",{})
                    last=max(before.get("generation",0),before.get("last",0))
                    generation=0
                    if model:
                        generation=last=last+1
                        glyphs.save(directory/"glyphs.npz",model)
                    write_json(directory/"glyphs.json",{"generation":generation,"last":last,"learner":glyphs.VERSION,"boards":len(samples),
                        "changed":sum(group["changed"] for group in model.values())})
                    if model:
                        # Cutouts gathered so far may be filed under the wrong side.
                        write_json(directory/"sprites.json",{"pieces":{},"scanned":False})
                        for index in sampled:
                            yield_to_reader()
                            try: process_page(book_id,index)
                            except HTTPException: continue
                            if complete(): break
                update_json(directory/"sprites.json",{"pieces":{}},lambda pool:{**pool,"scanned":True})
            except Exception:
                log.exception("Artwork scan failed for %s",book_id)
        context=copy_context()
        thread=threading.Thread(target=lambda:context.run(work),name=f"artwork-{book_id}",daemon=True)
        _scans[str(directory)]=thread
        thread.start()


@app.get("/api/books/{book_id}/artwork")
def artwork_status(book_id:str):
    directory=book_directory(book_id)
    pool=book_artwork(directory)
    found=[key for key in PIECES if key in pool.get("pieces",{})]
    running=_scans.get(str(directory))
    return {"pieces":found,"missing":[key for key in PIECES if key not in found],"scanning":bool(running and running.is_alive()),
            "glyphs":book_glyphs(directory)[0]}


def image_lock(directory:Path,index:int)->threading.Lock:
    with _guard: return _locks.setdefault(f"{directory}:{index}:image",threading.Lock())


def save_page_image(path:Path,pix)->None:
    """Write the page picture once, in one step, so it is never served half written."""
    temporary=path.with_name(path.name+"."+uuid.uuid4().hex+".tmp")
    try:
        temporary.write_bytes(pix.tobytes("png"))
        for attempt in range(6):
            try:
                os.replace(temporary,path)
                break
            except PermissionError:
                # Windows refuses while the file is being sent or scanned.
                if path.is_file(): break
                if attempt==5: raise
                time.sleep(.05*(attempt+1))
    finally:
        temporary.unlink(missing_ok=True)


def render_page(record:dict,index:int):
    """Open the book and return the page, its pixmap and the scale it was drawn at.

    The caller must keep ``document`` open while it uses the page.
    """
    document=pymupdf.open(record["source"])
    try:
        if document.is_reflowable: document.layout(width=672,height=1032,fontsize=13)
        page=document[index]
        scale=page_scale(page.rect.width,page.rect.height)
        pix=page.get_pixmap(matrix=pymupdf.Matrix(scale,scale),colorspace=pymupdf.csRGB,alpha=False)
    except Exception:
        document.close()
        raise
    return document,page,scale,pix


def page_image(book_id:str,index:int)->Path:
    """The page as printed, drawn without waiting for its diagrams to be read."""
    directory=book_directory(book_id)
    record=read_json(directory/"book.json",None)
    if not record or not 0<=index<record["pageCount"]: raise HTTPException(404,"Page not found")
    path=directory/"assets"/f"page-{index}.png"
    if path.is_file(): return path
    # Use the same render budget and lock order as diagram recognition.
    with rendering(), image_lock(directory,index):
        if path.is_file(): return path
        if not cloud.restore_file(Path(record["source"])):
            raise HTTPException(404,"The original book is unavailable. Please upload it again.")
        try:
            path.parent.mkdir(exist_ok=True)
            document,_,_,pix=render_page(record,index)
            with document: save_page_image(path,pix)
        except Exception as exc: raise HTTPException(400,"This page could not be rendered. Try another page or book.") from exc
    return path


def process_page(book_id:str,index:int,samples:list|None=None):
    """Recognise one page, or return what was recognised before.

    Given ``samples``, the page is always read afresh and each clearly read
    diagram's squares and tile-model reading are added to that list.
    """
    directory=book_directory(book_id)
    # Read under the store's lock: the record is rewritten whenever the book is opened.
    record=read_json(directory/"book.json",None)
    if not record or not 0<=index<record["pageCount"]: raise HTTPException(404,"Page not found")
    assets=directory/"assets"
    assets.mkdir(exist_ok=True)
    cached=directory/f"page-{index}-v4.json"
    with _guard: lock=_locks.setdefault(f"{directory}:{index}",threading.Lock())
    with lock, rendering():
        generation,model=book_glyphs(directory)
        if cached.exists() and samples is None:
            page=json.loads(cached.read_text(encoding="utf-8"))
            # A page read before the book's glyphs were learned is read again.
            if page.get("glyphs",0)==generation: return page
        detected=unread=None; diagnostics={}
        try:
            if not cloud.restore_file(Path(record["source"])):
                raise HTTPException(404,"The original book is unavailable. Please upload it again.")
            document,page,scale,pix=render_page(record,index)
            with document:
                rgb=np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width,3)
                image_name=f"page-{index}.png"
                # The picture may already have been drawn for the reader.
                with image_lock(directory,index):
                    if not (assets/image_name).is_file(): save_page_image(assets/image_name,pix)
                text=page.get_text()
                layer=read_layer(page,scale)
                def detail(rect):
                    """The diagram alone, at up to four times the page render."""
                    x,y,w,h=rect
                    zoom=min(4,glyphs.TILE*12/max(w,h))
                    if zoom<=1.2: return None
                    left,top=page.rect.x0,page.rect.y0
                    clip=pymupdf.Rect(left+x/scale,top+y/scale,left+(x+w)/scale,top+(y+h)/scale)
                    sharp=page.get_pixmap(matrix=pymupdf.Matrix(scale*zoom,scale*zoom),clip=clip,colorspace=pymupdf.csGRAY,alpha=False)
                    return np.frombuffer(sharp.samples,np.uint8).reshape(sharp.height,sharp.width)
                # A square picture placed in a box of another shape is a stretched diagram.
                stretches=set()
                for picture in page.get_image_info():
                    left,top,right,bottom=picture["bbox"]
                    if min(right-left,bottom-top)<60 or not picture["width"] or not picture["height"]: continue
                    factor=((right-left)/(bottom-top))/(picture["width"]/picture["height"])
                    if .5<factor<2 and abs(factor-1)>.06: stretches.add(round(factor,2))
                try:
                    detected=detect_boards(rgb,diagnostics,model,detail,tuple(sorted(stretches)[:3]))
                    unread=diagnostics.get("unread",[])
                except Exception:
                    # A missing model must never prevent opening/reading the book.
                    log.exception("Diagram recognition failed on page %s",index)
        except Exception as exc: raise HTTPException(400,"This page could not be rendered. Try another page or book.") from exc
        prefix=f"/api/books/{book_id}/assets/"
        boards=[]; warnings=[]
        try:
            if detected is None: raise RuntimeError("Recognition failed")
            for board in [*detected,*unread]:
                tiles,read=board.pop("tiles"),board.pop("read")
                if samples is not None and len(samples)<GLYPH_BOARDS and board["meanConfidence"]>=.75:
                    samples.append((tiles,read))
            identify_diagrams(directory,index,[*detected,*unread],pix.width,pix.height)
            missed=diagnostics.get("candidateCount",0)-len(detected)-len(unread)
            if missed>0:
                warnings.append(f"{missed} possible diagram{'s' if missed!=1 else ''} could not be read confidently and {'are' if missed!=1 else 'is'} not playable yet.")
            confident=[]
            for board in detected:
                art=recover_art(rgb,board,assets,f"{board['id']}-v4"+(f"g{generation}" if generation else ""))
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
            if detected is not None: log.exception("Diagram recognition failed on page %s",index)
        # Word positions are kept apart from the page record sent to the reader.
        write_json(directory/f"page-{index}-text.json",layer)
        result={"index":index,"width":pix.width,"height":pix.height,"imageUrl":prefix+image_name,"boards":boards,"warnings":warnings,"text":text,"hasText":bool(text.strip()),"textLayer":layer["kind"],"glyphs":generation}
        write_json(cached,result)
        if generation:
            # Cutouts from the reading this one replaces are no longer referenced.
            for stale in assets.glob(f"p{index}-b*-v4-*.png"): stale.unlink(missing_ok=True)
        return result


def page_view(book_id:str,index:int):
    """A recognised page with everything remembered about the book applied."""
    directory=book_directory(book_id)
    page=copy.deepcopy(process_page(book_id,index))
    prefix=f"/api/books/{book_id}/assets/"
    # The same address the reader shows while the diagrams are still being read.
    page["imageUrl"]=f"/api/books/{book_id}/pages/{index}/image"
    shared={key:prefix+entry["file"] for key,entry in book_artwork(directory).get("pieces",{}).items()}
    result=apply_corrections(directory,prefix,page,shared)
    if accounts.enabled():
        suffix="?account="+data_directory().name
        def scoped(value):
            if isinstance(value,dict): return {key:scoped(item) for key,item in value.items()}
            if isinstance(value,list): return [scoped(item) for item in value]
            if isinstance(value,str) and (value.startswith(prefix) or value==page["imageUrl"]): return value+suffix
            return value
        result=scoped(result)
    return result


def page_text(book_id:str,index:int)->dict:
    """The book's own words on a page, with positions, once it has been read."""
    process_page(book_id,index)
    return read_json(book_directory(book_id)/f"page-{index}-text.json",{"kind":"none","words":[]})


@app.get("/api/books/{book_id}/pages/{index}")
def get_page(book_id:str,index:int):
    with reading(): return page_view(book_id,index)


@app.get("/api/books/{book_id}/pages/{index}/image")
def get_page_image(book_id:str,index:int):
    with reading(): path=page_image(book_id,index)
    return FileResponse(path,media_type="image/png",headers={"Cache-Control":"private, max-age=86400"})


@app.get("/api/books/{book_id}/assets/{filename}")
def asset(book_id:str,filename:str):
    directory=book_directory(book_id)
    if not re.fullmatch(r"[a-zA-Z0-9_-]+\.png",filename): raise HTTPException(404,"Image not found")
    path=directory/"assets"/filename
    cloud.restore_file(path)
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
    app.mount("/",ReaderStaticFiles(directory=ROOT/"dist",html=True),name="frontend")
