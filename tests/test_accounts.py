"""Real account forms and two isolated libraries, on disposable local storage."""
import io
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import sys
import time

import httpx
import numpy as np
from PIL import Image
import pymupdf
import pytest


PASSWORD = "synthetic-account-password-86"


@pytest.fixture(scope="module")
def instance(tmp_path_factory):
    root = tmp_path_factory.mktemp("account-server")
    with socket.socket() as candidate:
        candidate.bind(("127.0.0.1", 0))
        port = candidate.getsockname()[1]
    env = {**os.environ, "CHESSLEAF_ACCOUNTS": "1", "CHESSLEAF_HOSTED": "", "DATABASE_URL": "", "CHESSLEAF_DATA_DIR": str(root), "CHESSLEAF_ART_SCAN": "0", "CHESSLEAF_DEMO_BOOK": "", "GOOGLE_OAUTH_CLIENT_ID": "synthetic-google-client", "GOOGLE_OAUTH_CLIENT_SECRET": "synthetic-google-secret", "GITHUB_OAUTH_CLIENT_ID": "synthetic-github-client", "GITHUB_OAUTH_CLIENT_SECRET": "synthetic-github-secret", "EMAIL_HOST": "", "EMAIL_HOST_USER": "", "EMAIL_HOST_PASSWORD": ""}
    log = (root / "server.log").open("w")
    process = subprocess.Popen([sys.executable, "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", str(port)], env=env, stdout=log, stderr=log, cwd=Path(__file__).resolve().parents[1])
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(160):
            try:
                if httpx.get(base + "/api/health", timeout=1).status_code == 200:
                    break
            except httpx.HTTPError:
                pass
            if process.poll() is not None:
                pytest.fail((root / "server.log").read_text())
            time.sleep(.1)
        else:
            pytest.fail("Disposable account server did not start.")
        yield base, root
    finally:
        process.terminate()
        process.wait(timeout=10)
        log.close()


def csrf(client, path):
    result = client.get(path)
    assert result.status_code == 200
    match = re.search(r'name="csrfmiddlewaretoken" value="([^"]+)"', result.text)
    assert match
    return match[1]


def signup(client, username):
    result = client.post("/api/accounts/signup/", data={"csrfmiddlewaretoken": csrf(client, "/api/accounts/signup/"), "username": username, "email": username + "@example.test", "password1": PASSWORD, "password2": PASSWORD})
    assert result.status_code == 302, result.text[-1500:]
    user = client.get("/api/library/config").json()["user"]
    client.headers["X-Chessleaf-Account"] = user["id"]
    return user


def login(client, username, password=PASSWORD):
    response = client.post("/api/accounts/login/", data={"csrfmiddlewaretoken": csrf(client, "/api/accounts/login/"), "login": username, "password": password})
    if response.status_code == 302:
        client.headers["X-Chessleaf-Account"] = client.get("/api/library/config").json()["user"]["id"]
    return response


def fixture_pdf():
    image = np.full((400, 400), 255, np.uint8)
    for row in range(8):
        for column in range(8):
            image[40+row*40:80+row*40, 40+column*40:80+column*40] = 255 if (row+column) % 2 == 0 else 150
    buffer = io.BytesIO()
    Image.fromarray(image).save(buffer, format="PNG")
    with pymupdf.open() as document:
        page = document.new_page(width=400, height=600)
        page.insert_text((30, 30), "Original synthetic account isolation test")
        page.insert_image(pymupdf.Rect(100, 100, 300, 300), stream=buffer.getvalue())
        return document.tobytes()


def test_registration_csrf_sessions_and_provider_scopes(instance):
    base, root = instance
    with httpx.Client(base_url=base, follow_redirects=False) as client:
        assert client.get("/api/books").status_code == 401
        assert client.post("/api/accounts/signup/", data={"username": "forged"}).status_code == 403
        user = signup(client, "formsuser")
        assert user["username"] == "formsuser"
        response = client.get("/api/accounts/profile/")
        assert response.status_code == 200 and "Your account" in response.text
        assert response.headers["cache-control"] == "no-store"
        token = csrf(client, "/api/accounts/profile/")
        response = client.post("/api/accounts/google/login/", data={"csrfmiddlewaretoken": token})
        assert response.status_code == 302
        from urllib.parse import parse_qs, urlsplit
        query = parse_qs(urlsplit(response.headers["location"]).query)
        assert set(query["scope"][0].split()) == {"openid", "profile", "email"}
        assert query["redirect_uri"] == [base + "/api/accounts/google/login/callback/"]
        assert query["state"] and query["code_challenge_method"] == ["S256"]
        response = client.post("/api/accounts/github/login/", data={"csrfmiddlewaretoken": token})
        assert response.status_code == 302
        query = parse_qs(urlsplit(response.headers["location"]).query)
        assert set(query["scope"][0].split()) == {"user:email"}
        assert query["redirect_uri"] == [base + "/api/accounts/github/login/callback/"]
        copied_cookie = httpx.Cookies(client.cookies)
        assert client.post("/logout").status_code == 303
        assert client.get("/api/books").status_code == 401
        with httpx.Client(base_url=base, cookies=copied_cookie) as old_session:
            assert old_session.get("/api/books").status_code == 401
        assert login(client, "formsuser@example.test").status_code == 302
        assert client.get("/api/library/config").json()["user"]["id"] == user["id"]
        assert client.post("/api/accounts/login/", data={"csrfmiddlewaretoken": csrf(client, "/api/accounts/profile/"), "login": "formsuser", "password": PASSWORD}, headers={"Origin": "https://foreign.example"}).status_code == 403
        response = client.get("/api/accounts/github/login/callback/?code=sensitive-test-code&state=invalid-state")
        assert response.status_code == 401
        assert "sensitive-test-code" not in (root / "server.log").read_text()
        assert client.get("/api/books", headers={"X-Chessleaf-Account": ""}).status_code == 409
    with sqlite3.connect(root / "accounts.sqlite3") as connection:
        password_hash = connection.execute("SELECT password FROM auth_user WHERE username='formsuser'").fetchone()[0]
        assert password_hash.startswith("pbkdf2_sha256$") and PASSWORD not in password_hash
        assert connection.execute("SELECT COUNT(*) FROM socialaccount_socialtoken").fetchone()[0] == 0


def test_same_book_has_private_corrections_analysis_images_and_model_keys(instance):
    base, root = instance
    source = fixture_pdf()
    with httpx.Client(base_url=base, follow_redirects=False, timeout=40) as first, httpx.Client(base_url=base, follow_redirects=False, timeout=40) as second:
        alice, bob = signup(first, "libraryalice"), signup(second, "librarybob")
        upload = first.post("/api/books", files={"file": ("Shared synthetic book.pdf", source, "application/pdf")})
        assert upload.status_code == 200
        book = upload.json()["id"]
        assert second.get("/api/books").json() == {"books": []}
        for suffix in ("", "/pages/0", "/analysis?page=0", "/lines?sourcePage=0", "/assets/page-0.png"):
            assert second.get(f"/api/books/{book}" + suffix).status_code == 404
        page = first.get(f"/api/books/{book}/pages/0").json()
        diagram = page["boards"][0]["id"]
        rows = ["1111k111", *(["11111111"] * 5), "1111P111", "1111K111"]
        correction = first.put(f"/api/books/{book}/diagrams/{diagram}", json={"rows": rows, "orientation": "white", "turn": "w"})
        assert correction.status_code == 200, correction.text
        corrected = correction.json()
        saved = first.put(f"/api/books/{book}/analysis/{diagram}", json={"rootFen": corrected["fen"], "nodes": [{"id": "alice-e4", "parent": None, "uci": "e2e4"}], "current": "alice-e4"})
        assert saved.status_code == 200
        token = first.get("/api/ai/session").json()["sessionToken"]
        assert first.put("/api/ai/settings", headers={"X-Chessleaf-Session": token}, json={"provider": "api", "model": "synthetic-model", "apiKey": "sk-account-isolation-synthetic"}).status_code == 200
        assert second.post("/api/books", files={"file": ("Shared synthetic book.pdf", source, "application/pdf")}).json()["id"] == book
        other = second.get(f"/api/books/{book}/pages/0").json()
        assert not other["boards"][0].get("corrected")
        assert second.get(f"/api/books/{book}/analysis?page=0").json() == {"analysis": {}}
        assert second.get(corrected["backgroundUrl"]).status_code == 409
        assert second.get(corrected["backgroundUrl"].split("?")[0]).status_code == 404
        other_token = second.get("/api/ai/session").json()["sessionToken"]
        assert other_token != token
        settings = second.get("/api/ai/settings", headers={"X-Chessleaf-Session": other_token}).json()
        assert settings["provider"] == "local" and not settings["hasApiKey"]
        assert second.get("/api/ai/settings", headers={"X-Chessleaf-Session": token}).status_code == 403
        assert second.put(f"/api/books/{book}/progress", headers={"X-Chessleaf-Account": alice["id"]}, json={"page": 0}).status_code == 409
        assert first.get(f"/api/books/{book}/analysis?page=0").json()["analysis"][diagram]["w"]["current"] == "alice-e4"
        assert (root / "users" / alice["id"] / book / "corrections.json").is_file()
        assert not (root / "users" / bob["id"] / book / "corrections.json").exists()


def test_password_change_revokes_other_device_session(instance):
    base, _ = instance
    with httpx.Client(base_url=base, follow_redirects=False) as first, httpx.Client(base_url=base, follow_redirects=False) as phone:
        signup(first, "passworduser")
        assert login(phone, "passworduser").status_code == 302
        response = first.post("/api/accounts/password/change/", data={"csrfmiddlewaretoken": csrf(first, "/api/accounts/password/change/"), "oldpassword": PASSWORD, "password1": "Nimbus!orchard!violet!8726", "password2": "Nimbus!orchard!violet!8726"})
        assert response.status_code == 302, re.findall(r'<ul class="errorlist[^>]*>(.*?)</ul>', response.text, re.S)
        assert first.get("/api/books").status_code == 200
        assert phone.get("/api/books").status_code == 401


def test_social_linking_does_not_merge_matching_emails_or_remove_last_identity(instance):
    _, root = instance
    # Isolate Django's settings registry from the API's default local test process.
    script = r'''
import os
from pathlib import Path
from types import SimpleNamespace
from server.accounts import configure
configure(Path(os.environ['CHESSLEAF_DATA_DIR']))
from django.contrib.auth import get_user_model
from django.test import Client, RequestFactory
from django.contrib.messages.storage.fallback import FallbackStorage
from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount, SocialLogin
from allauth.core.exceptions import ImmediateHttpResponse
from server.account_adapters import ChessleafSocialAccountAdapter
User = get_user_model()
owner = User.objects.create_user(username='socialowner', email='owner@example.test')
owner.set_unusable_password(); owner.save()
connection = SocialAccount.objects.create(user=owner, provider='github', uid='synthetic-owner')
request = RequestFactory().get('/')
from django.contrib.auth.models import AnonymousUser
request.user = AnonymousUser(); request.session = {}; request._messages = FallbackStorage(request)
candidate = SocialLogin(user=User(email='OWNER@example.test'), account=SocialAccount(provider='google', uid='synthetic-other'), email_addresses=[EmailAddress(email='OWNER@example.test', verified=True)])
try:
    ChessleafSocialAccountAdapter().pre_social_login(request, candidate)
    raise AssertionError('Matching email was automatically merged')
except ImmediateHttpResponse:
    pass
assert SocialAccount.objects.filter(user=owner).count() == 1
client = Client(); client.force_login(owner, backend='django.contrib.auth.backends.ModelBackend')
client.post('/disconnect/github/')
assert SocialAccount.objects.filter(pk=connection.pk).exists()
owner.set_password('synthetic-second-sign-in-method'); owner.save()
client.force_login(owner, backend='django.contrib.auth.backends.ModelBackend')
client.post('/disconnect/github/')
assert not SocialAccount.objects.filter(pk=connection.pk).exists()
'''
    env = {**os.environ, "CHESSLEAF_ACCOUNTS": "1", "CHESSLEAF_HOSTED": "", "DATABASE_URL": "", "CHESSLEAF_DATA_DIR": str(root / "policy-test"), "GITHUB_OAUTH_CLIENT_ID": "synthetic-github-client", "GITHUB_OAUTH_CLIENT_SECRET": "synthetic-github-secret"}
    result = subprocess.run([sys.executable, "-c", script], env=env, capture_output=True, text=True, timeout=40)
    assert result.returncode == 0, result.stderr
