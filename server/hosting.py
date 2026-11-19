"""Protect hosted libraries and bind every API call to its signed-in owner."""
from __future__ import annotations

import hashlib
import hmac
import os
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Form, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from .cloud import hosted
from . import accounts
from .library_context import library_root
from starlette.concurrency import run_in_threadpool

COOKIE = "__Host-chessleaf"
OFFLINE_LIBRARY_COOKIE = "chessleaf-offline-library"
LIFETIME = 30 * 86400
_attempts = {}
_lock = threading.Lock()


def _signature(value: str) -> str:
    return hmac.new(os.environ["CHESSLEAF_PASSWORD"].encode(), value.encode(), hashlib.sha256).hexdigest()


def authenticated(request: Request) -> bool:
    if not hosted():
        return False
    value = request.cookies.get(COOKIE, "")
    try:
        expires, signature = value.split(".")
        return time.time() < int(expires) <= time.time() + LIFETIME + 60 and hmac.compare_digest(signature, _signature(expires))
    except (ValueError, TypeError):
        return False


def _same_origin(request: Request) -> bool:
    origin = request.headers.get("origin")
    if not origin:
        return True
    try:
        source = urlsplit(origin)
        target = request.url
        return source.scheme == target.scheme and source.netloc == target.netloc
    except ValueError:
        return False


def _login(error="", status=200):
    return HTMLResponse("""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#183e32"><title>Open your library · Chessleaf</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f4f1e8;color:#24372e;font:17px/1.6 system-ui;padding:24px}main{max-width:380px;width:100%}img{width:48px;height:48px}h1{font:normal 38px/1.15 Georgia;margin:24px 0 16px}p{color:#59665c}label{display:block;font-weight:600;margin-top:28px}input,button{width:100%;font:inherit;border-radius:8px;padding:13px 15px}input{border:1px solid #a7afa4;background:#fff;margin:8px 0 16px}button{border:0;background:#234d3d;color:#fff;cursor:pointer}.error{color:#9c3027}small{display:block;margin-top:20px;color:#687469}</style>
<main><img src="/leaf.svg" alt=""><h1>A little closer<br>to the book.</h1><p>Open your private Chessleaf library.</p><form action="/login" method="post"><label for="password">Library password</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256" autofocus><button>Open your library</button></form><p class="error" role="alert">""" + error + """</p><small>Use the same password on your phone and laptop. Your library stays signed in for 30 days.</small></main></html>""", status_code=status, headers={"Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'"})


def install_hosting(app, root=None):
    root = root or (lambda: Path(os.environ.get("CHESSLEAF_DATA_DIR", ".chessleaf")))
    if accounts.enabled():
        accounts.configure(root())
        app.mount("/api/accounts", accounts.application())
    if hosted() and not accounts.enabled() and len(os.environ.get("CHESSLEAF_PASSWORD", "")) < 20:
        raise RuntimeError("Hosted library password must contain at least 20 characters.")

    @app.middleware("http")
    async def private_library(request: Request, call_next):
        account_mode = accounts.enabled()
        protected = hosted() or account_mode
        context_token = None
        if protected:
            path = request.url.path
            user = None
            if account_mode and not path.startswith("/api/accounts/") and path != "/api/health":
                user = await run_in_threadpool(accounts.lookup, request.cookies.get(accounts.cookie_name(), ""))
            request.state.user = user
            request.state.library_authenticated = bool(user) if account_mode else authenticated(request)
            identities = [value for value in (request.headers.get("X-Chessleaf-Account"), request.query_params.get("account")) if value]
            if request.method not in {"GET", "HEAD", "OPTIONS"} and not _same_origin(request):
                return JSONResponse({"detail": "Open this action from Chessleaf itself."}, status_code=403)
            private_api = path.startswith("/api/") and not path.startswith("/api/accounts/") and path not in {"/api/health", "/api/library/config"}
            if private_api and not request.state.library_authenticated:
                return JSONResponse({"detail": "Sign in to your library to continue."}, status_code=401, headers={"Cache-Control": "no-store"})
            if account_mode and user and ((private_api and (not identities or any(value != user["id"] for value in identities))) or (path == "/logout" and any(value != user["id"] for value in identities))):
                return JSONResponse({"detail": "Your signed-in account changed. Reload Chessleaf before continuing."}, status_code=409, headers={"Cache-Control": "no-store", "X-Chessleaf-Account-Changed": "1"})
            if user:
                directory = root() / "users" / user["id"]
                directory.mkdir(parents=True, exist_ok=True)
                context_token = library_root.set(directory)
        try:
            response = await call_next(request)
        finally:
            if context_token is not None:
                library_root.reset(context_token)
        if protected:
            response.headers["X-Content-Type-Options"] = "nosniff"
            response.headers["Referrer-Policy"] = "same-origin"
            if request.url.path.startswith(("/api/", "/api/accounts/")):
                response.headers["Cache-Control"] = "no-store"
            if request.url.path.startswith("/api/accounts/"):
                response.headers["X-Frame-Options"] = "DENY"
                # A replaced or expired login must not leave the previous
                # account selected on a later offline launch.
                session_prefix = accounts.cookie_name() + "="
                if any(header.startswith(session_prefix) for header in response.headers.getlist("set-cookie")):
                    response.delete_cookie(OFFLINE_LIBRARY_COOKIE, secure=hosted())
        return response

    @app.get("/api/library/config")
    def config(request: Request):
        value = {"hosted": hosted() or accounts.enabled(), "authenticated": getattr(request.state, "library_authenticated", False)}
        library = "shared" if value["hosted"] else "local"
        if accounts.enabled():
            user = getattr(request.state, "user", None)
            from . import cloud
            value.update({"accounts": True, "user": user, "legacyOwner": bool(user and cloud.legacy_claimed_by(user["id"]))})
            if user:
                library = "account-" + user["id"]
        response = JSONResponse(value, headers={"Cache-Control": "no-store"})
        # This cookie selects an on-device download library. It is never used
        # to authorize API access and contains no session credential.
        if value["hosted"] and not value["authenticated"]:
            response.delete_cookie(OFFLINE_LIBRARY_COOKIE, secure=hosted())
        elif request.cookies.get(OFFLINE_LIBRARY_COOKIE) != library or library == "local":
            response.set_cookie(OFFLINE_LIBRARY_COOKIE, library, max_age=LIFETIME, secure=hosted())
        return response

    @app.get("/login")
    def login_page():
        if accounts.enabled():
            return RedirectResponse("/api/accounts/login/", status_code=303)
        return _login() if hosted() else RedirectResponse("/")

    @app.post("/login")
    def login(request: Request, password: str = Form(max_length=256)):
        if accounts.enabled():
            return RedirectResponse("/api/accounts/login/", status_code=303)
        if not hosted():
            return RedirectResponse("/", status_code=303)
        peer = request.client.host if request.client else "unknown"
        now = time.time()
        with _lock:
            for key in list(_attempts):
                if _attempts[key][1] < now - 900:
                    del _attempts[key]
            count, started = _attempts.get(peer, (0, now))
            if count >= 10 or len(_attempts) > 10000:
                return _login("Too many attempts. Please try again in 15 minutes.", 429)
            actual = hashlib.sha256(password.encode()).digest()
            expected = hashlib.sha256(os.environ["CHESSLEAF_PASSWORD"].encode()).digest()
            if not hmac.compare_digest(actual, expected):
                _attempts[peer] = (count + 1, started)
                return _login("That password did not match. Please try again.", 401)
            _attempts.pop(peer, None)
        expires = str(int(now + LIFETIME))
        response = RedirectResponse("/", status_code=303, headers={"Cache-Control": "no-store"})
        response.set_cookie(COOKIE, expires + "." + _signature(expires), max_age=LIFETIME, secure=True, httponly=True, samesite="strict", path="/")
        response.delete_cookie(OFFLINE_LIBRARY_COOKIE, secure=True)
        return response

    @app.post("/logout")
    async def logout(request: Request):
        if accounts.enabled():
            await run_in_threadpool(accounts.sign_out, request.cookies.get(accounts.cookie_name(), ""))
            response = RedirectResponse("/api/accounts/login/", status_code=303, headers={"Cache-Control": "no-store"})
            response.delete_cookie(accounts.cookie_name(), secure=hosted(), httponly=True, samesite="lax", path="/")
            response.delete_cookie(OFFLINE_LIBRARY_COOKIE, secure=hosted())
            return response
        response = RedirectResponse("/login", status_code=303, headers={"Cache-Control": "no-store"})
        response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="strict", path="/")
        response.delete_cookie(OFFLINE_LIBRARY_COOKIE, secure=True)
        return response
