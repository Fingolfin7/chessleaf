"""Backend checks use generated documents; copyrighted books are never fixtures."""
import io
import os
import tempfile
import zipfile
from pathlib import Path

os.environ["CHESSLEAF_DATA_DIR"]=tempfile.mkdtemp(prefix="chessleaf-test-")

import numpy as np
import anyio
import httpx
import pymupdf
from fastapi.testclient import TestClient

from server.app import app
from server.recognition import board_candidates, labels_to_fen, piece_alpha, recover_art

client=TestClient(app)


def test_health_responds_without_an_available_worker_thread():
    async def probe():
        limiter = anyio.to_thread.current_default_thread_limiter()
        original_limit = limiter.total_tokens
        limiter.total_tokens = 1
        try:
            async with limiter:
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app),
                    base_url="http://testserver",
                ) as client:
                    with anyio.fail_after(2):
                        response = await client.get("/api/health")
                    assert response.status_code == 200
                    assert response.json() == {"status": "ok", "app": "Chessleaf"}
        finally:
            limiter.total_tokens = original_limit

    anyio.run(probe)


def pdf_bytes():
    with pymupdf.open() as document:
        page=document.new_page(width=400,height=600)
        page.insert_text((30,40),"Chessleaf test page")
        return document.tobytes()


def test_upload_render_and_private_metadata():
    response=client.post("/api/books",files={"file":("My endgames.pdf",pdf_bytes(),"application/pdf")})
    assert response.status_code==200
    book=response.json()
    assert book["pageCount"]==1
    assert book["title"]=="My endgames"
    assert "source" not in book
    page=client.get(f"/api/books/{book['id']}/pages/0")
    assert page.status_code==200
    data=page.json()
    assert data["width"]==800
    assert data["boards"]==[]
    assert client.get(data["imageUrl"]).headers["content-type"]=="image/png"
    assert client.get(f"/api/books/{book['id']}/pages/1").status_code==404
    assert client.get(f"/api/books/{book['id']}").json().get("source") is None
    assert client.get(f"/api/books/{book['id']}/assets/book.json").status_code==404


def test_page_picture_is_served_before_its_diagrams_are_read():
    from server import app as reader
    with pymupdf.open() as document:
        for number in range(2):
            document.new_page(width=400,height=600).insert_text((30,40),f"Picture first {number}")
        content=document.tobytes()
    book=client.post("/api/books",files={"file":("Picture first.pdf",content,"application/pdf")}).json()
    directory=reader.book_directory(book["id"])
    picture=client.get(f"/api/books/{book['id']}/pages/1/image")
    assert picture.status_code==200 and picture.headers["content-type"]=="image/png"
    assert picture.content.startswith(b"\x89PNG")
    # Only the picture was drawn; the page has not been recognised yet.
    assert not (directory/"page-1-v4.json").exists()
    page=client.get(f"/api/books/{book['id']}/pages/1").json()
    assert page["imageUrl"]==f"/api/books/{book['id']}/pages/1/image"
    assert client.get(page["imageUrl"]).content==picture.content
    assert client.get(f"/api/books/{book['id']}/pages/2/image").status_code==404
    assert not list((directory/"assets").glob("*.tmp"))


def test_background_reading_waits_for_page_turns():
    import threading
    import time
    from server import app as reader
    finished=threading.Event()
    with reader.reading():
        waiting=threading.Thread(target=lambda:(reader.yield_to_reader(),finished.set()))
        waiting.start()
        time.sleep(.3)
        assert not finished.is_set()
    waiting.join(5)
    assert finished.is_set()


def test_reject_invalid_files_and_unknown_ids():
    assert client.post("/api/books",files={"file":("x.exe",b"abc")}).status_code==400
    assert client.post("/api/books",files={"file":("x.pdf",b"bad")}).status_code==400
    assert client.post("/api/books",files={"file":("x.pdf",b"")}).status_code==400
    assert client.get("/api/books/not-a-book/pages/0").status_code==404


def test_find_board_not_text_rectangle():
    image=np.full((700,500),255,np.uint8)
    import cv2
    for r in range(8):
        for c in range(8):
            if (r+c)%2: image[100+r*32:100+(r+1)*32,80+c*32:80+(c+1)*32]=140
    cv2.rectangle(image,(79,99),(337,357),0,2)
    boxes=board_candidates(image)
    assert len(boxes)==1
    x,y,w,h=boxes[0]
    assert abs(x-79)<3 and abs(y-99)<3
    assert abs(w-259)<4


def test_fen_compression_and_piece_white_interior():
    labels=np.full((8,8),"1")
    labels[0,4]="k"; labels[7,4]="K"
    assert labels_to_fen(labels)=="4k3/8/8/8/8/8/8/4K3 w - - 0 1"
    import cv2
    background=np.full((48,48),255,np.uint8)
    tile=background.copy()
    cv2.circle(tile,(24,24),10,0,3)
    alpha=piece_alpha(tile,background)
    assert alpha[24,24]==255
    assert alpha[1,1]==0


def test_notation_route():
    data=client.post("/api/notation",json={"text":"1. P-K4 P-K4 2. Kt-KB3"}).json()
    assert [move["san"] for move in data["moves"]]==["e4","e5","Nf3"]


def test_epub_upload_and_stable_page_layout():
    output=io.BytesIO()
    with zipfile.ZipFile(output,"w") as epub:
        epub.writestr("mimetype","application/epub+zip")
        epub.writestr("META-INF/container.xml",'''<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>''')
        epub.writestr("content.opf",'''<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Generated endgames</dc:title><dc:identifier id="id">chessleaf-tests</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>''')
        epub.writestr("chapter.xhtml",'''<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body><h1>Endgames</h1><p>White to play.</p></body></html>''')
    response=client.post("/api/books",files={"file":("test.epub",output.getvalue(),"application/epub+zip")})
    assert response.status_code==200
    book=response.json()
    assert book["format"]=="EPUB"
    assert book["title"]=="Generated endgames"
    page=client.get(f"/api/books/{book['id']}/pages/0").json()
    assert page["width"]==1344
    assert page["hasText"]


def test_recovered_art_preserves_colour_and_transparent_cell(tmp_path):
    import cv2
    from PIL import Image
    board=np.zeros((256,256,3),np.uint8)
    labels=np.full((8,8),"1")
    for r in range(8):
        for c in range(8):
            board[r*32:(r+1)*32,c*32:(c+1)*32]=(240,230,200) if (r+c)%2==0 else (160,190,120)
    labels[0,4]="k"; labels[7,4]="K"
    cv2.circle(board,(4*32+16,16),8,(10,20,180),-1)
    cv2.circle(board,(4*32+16,7*32+16),8,(220,20,10),-1)
    art=recover_art(board,{"rect":[0,0,256,256],"labels":labels},tmp_path,"sample")
    sprite=np.array(Image.open(tmp_path/art["sprites"]["wK"]))
    assert sprite.shape==(32,32,4)
    assert list(sprite[16,16,:3])==[220,20,10]
    assert sprite[0,0,3]==0
    background=np.array(Image.open(tmp_path/art["backgroundUrl"]))
    assert background.shape==(256,256,3)
    assert background[0,0,0]!=background[0,0,2]
