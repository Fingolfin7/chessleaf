"""Run inside the built image: recognize a synthetic book within 512 MB."""
import io
import json
import time
import urllib.request
import urllib.parse
import http.cookiejar
import re

import pymupdf
from PIL import Image, ImageDraw


opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
account_id = None


def request(path, data=None, headers=None):
    headers = dict(headers or {})
    if account_id:
        headers["X-Chessleaf-Account"] = account_id
    with opener.open(urllib.request.Request(
        "http://127.0.0.1:10000" + path, data=data, headers=headers,
    ), timeout=90) as response:
        return response.read()


for attempt in range(60):
    try:
        assert json.loads(request("/api/health"))["status"] == "ok"
        break
    except OSError:
        if attempt == 59:
            raise
        time.sleep(.5)

if json.loads(request("/api/library/config")).get("accounts"):
    page = request("/api/accounts/signup/").decode()
    csrf = re.search(r'name="csrfmiddlewaretoken" value="([^"]+)"', page).group(1)
    password = "Container!orchard!violet!8726"
    body = urllib.parse.urlencode({"csrfmiddlewaretoken": csrf, "username": "containercheck", "email": "containercheck@example.test", "password1": password, "password2": password}).encode()
    request("/api/accounts/signup/", body, {"Content-Type": "application/x-www-form-urlencoded"})
    session = json.loads(request("/api/library/config"))
    assert session["authenticated"]
    account_id = session["user"]["id"]

image = Image.new("RGB", (400, 400), "white")
draw = ImageDraw.Draw(image)
for row in range(8):
    for column in range(8):
        x, y = 40 + column * 40, 40 + row * 40
        draw.rectangle((x, y, x + 39, y + 39), fill="white" if (row + column) % 2 == 0 else (150, 150, 150))
draw.rectangle((39, 39, 360, 360), outline="black", width=2)
png = io.BytesIO()
image.save(png, format="PNG")
with pymupdf.open() as document:
    page = document.new_page(width=800, height=1200)
    page.insert_text((60, 80), "Synthetic container check")
    page.insert_image(pymupdf.Rect(200, 200, 600, 600), stream=png.getvalue())
    pdf = document.tobytes()

boundary = "chessleaf-synthetic-container-check"
body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="Container check.pdf"\r\n'
        'Content-Type: application/pdf\r\n\r\n').encode() + pdf + f"\r\n--{boundary}--\r\n".encode()
book = json.loads(request("/api/books", body, {"Content-Type": f"multipart/form-data; boundary={boundary}"}))
page = json.loads(request(f"/api/books/{book['id']}/pages/0"))
assert page["width"] == 1600 and page["height"] == 2400
assert page["boards"], "Synthetic checkerboard was not detected"
assert request(page["imageUrl"]).startswith(b"\x89PNG")
print("Container accounts, upload, rendering, ONNX recognition and image delivery passed under the 512 MB limit.")
