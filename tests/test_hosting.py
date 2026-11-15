"""Hosted access is tested separately from the existing trusted-LAN behavior."""
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server import hosting

PASSWORD = "test-only-library-password-32-characters"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("CHESSLEAF_HOSTED", "1")
    monkeypatch.setenv("CHESSLEAF_PASSWORD", PASSWORD)
    monkeypatch.setattr(hosting, "_attempts", {})
    app = FastAPI()
    hosting.install_hosting(app)

    @app.get("/api/books")
    def books():
        return {"private": True}

    @app.get("/api/books/test/assets/page.png")
    def image():
        return {"private": True}

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    return TestClient(app, base_url="https://chessleaf.example", follow_redirects=False)


def test_login_protects_library_and_assets_and_survives_new_session(client):
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/books").status_code == 401
    assert client.get("/api/books/test/assets/page.png").status_code == 401
    assert client.get("/api/library/config").json() == {"hosted": True, "authenticated": False}
    assert client.post("/login", data={"password": "wrong"}).status_code == 401
    result = client.post("/login", data={"password": PASSWORD})
    assert result.status_code == 303
    cookie = result.headers["set-cookie"]
    assert "Secure" in cookie and "HttpOnly" in cookie and "SameSite=strict" in cookie
    assert PASSWORD not in cookie
    assert client.get("/api/books").json() == {"private": True}
    assert client.get("/api/library/config").json()["authenticated"] is True
    assert client.get("/api/books").headers["cache-control"] == "no-store"
    client.post("/logout")
    assert client.get("/api/books").status_code == 401


def test_origin_cookie_tampering_expiry_and_attempt_limit(client):
    assert client.post("/login", headers={"Origin": "https://attacker.example"}, data={"password": PASSWORD}).status_code == 403
    expired = str(int(time.time()) - 5)
    client.cookies.set(hosting.COOKIE, expired + "." + hosting._signature(expired))
    assert client.get("/api/books").status_code == 401
    client.cookies.set(hosting.COOKIE, str(int(time.time()) + 100) + ".forged")
    assert client.get("/api/books").status_code == 401
    for _ in range(10):
        assert client.post("/login", data={"password": "wrong"}).status_code == 401
    assert client.post("/login", data={"password": PASSWORD}).status_code == 429


def test_unsafe_hosted_configuration_fails_closed(monkeypatch):
    monkeypatch.setenv("CHESSLEAF_HOSTED", "1")
    monkeypatch.setenv("CHESSLEAF_PASSWORD", "short")
    with pytest.raises(RuntimeError):
        hosting.install_hosting(FastAPI())


def test_local_library_does_not_acquire_hosted_login(monkeypatch):
    monkeypatch.delenv("CHESSLEAF_HOSTED", raising=False)
    app = FastAPI()
    hosting.install_hosting(app)
    client = TestClient(app, follow_redirects=False)
    assert client.get("/api/library/config").json()["hosted"] is False
    assert client.get("/login").status_code == 307
