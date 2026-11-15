"""Django-allauth account sessions alongside the FastAPI reader.

Provider scopes and explicit account linking follow AutumnWeb's users app.
The account layer is loaded only when CHESSLEAF_ACCOUNTS=1.
"""
from __future__ import annotations

import hashlib
import os
import logging
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, unquote, urlsplit


class AccountAccessFilter(logging.Filter):
    """Keep OAuth codes/state and password-reset tokens out of access logs."""
    def filter(self, record):
        if isinstance(record.args, tuple) and len(record.args) == 5:
            args = list(record.args)
            path = str(args[2])
            if path.startswith("/api/accounts/"):
                path = path.split("?", 1)[0]
                if path.startswith("/api/accounts/password/reset/key/"):
                    path = "/api/accounts/password/reset/key/[redacted]/"
                args[2] = path
                record.args = tuple(args)
        return True


def enabled() -> bool:
    return os.environ.get("CHESSLEAF_ACCOUNTS") == "1"


def configure(root: Path):
    import django
    from django.conf import settings
    if settings.configured:
        return
    root.mkdir(parents=True, exist_ok=True)
    secure = os.environ.get("CHESSLEAF_HOSTED") == "1"
    url = os.environ.get("DATABASE_URL")
    if url:
        source = urlsplit(url)
        database = {"ENGINE": "django.db.backends.postgresql", "NAME": unquote(source.path.lstrip("/")),
                    "USER": unquote(source.username or ""), "PASSWORD": unquote(source.password or ""),
                    "HOST": source.hostname, "PORT": source.port or 5432, "CONN_MAX_AGE": 0,
                    "OPTIONS": {"sslmode": parse_qs(source.query).get("sslmode", ["require"])[0], "connect_timeout": 15}}
        if "channel_binding" in parse_qs(source.query):
            database["OPTIONS"]["channel_binding"] = parse_qs(source.query)["channel_binding"][0]
    else:
        if secure:
            raise RuntimeError("Hosted accounts require PostgreSQL.")
        database = {"ENGINE": "django.db.backends.sqlite3", "NAME": str(root / "accounts.sqlite3"), "OPTIONS": {"timeout": 30}}
    secret = os.environ.get("CHESSLEAF_ENCRYPTION_KEY")
    if not secret:
        if secure:
            raise RuntimeError("Hosted accounts require a stable encryption key.")
        from cryptography.fernet import Fernet
        key_path = root / "account-key"
        if not key_path.exists():
            with os.fdopen(os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
                stream.write(Fernet.generate_key())
        secret = key_path.read_text()
    google = bool(os.environ.get("GOOGLE_OAUTH_CLIENT_ID") and os.environ.get("GOOGLE_OAUTH_CLIENT_SECRET"))
    github = bool(os.environ.get("GITHUB_OAUTH_CLIENT_ID") and os.environ.get("GITHUB_OAUTH_CLIENT_SECRET"))
    providers = {"google": {"SCOPE": ["openid", "profile", "email"], "AUTH_PARAMS": {"access_type": "online"}, "OAUTH_PKCE_ENABLED": True},
                 "github": {"SCOPE": ["user:email"]}}
    for provider, active in (("google", google), ("github", github)):
        if active:
            providers[provider]["APP"] = {"client_id": os.environ[provider.upper() + "_OAUTH_CLIENT_ID"], "secret": os.environ[provider.upper() + "_OAUTH_CLIENT_SECRET"], "key": ""}
    email_ready = bool(os.environ.get("EMAIL_HOST") and os.environ.get("EMAIL_HOST_USER") and os.environ.get("EMAIL_HOST_PASSWORD"))
    settings.configure(
        SECRET_KEY=hashlib.sha256(("chessleaf-accounts:" + secret).encode()).hexdigest(), DEBUG=False,
        ALLOWED_HOSTS=[urlsplit(os.environ.get("CHESSLEAF_PUBLIC_URL", "https://chessleaf.onrender.com")).hostname, "localhost", "127.0.0.1", "testserver", "chessleaf.example"],
        ROOT_URLCONF="server.account_urls", DATABASES={"default": database}, DEFAULT_AUTO_FIELD="django.db.models.BigAutoField",
        INSTALLED_APPS=["django.contrib.auth", "django.contrib.contenttypes", "django.contrib.sessions", "django.contrib.messages", "allauth", "allauth.account", "allauth.socialaccount", "allauth.socialaccount.providers.google", "allauth.socialaccount.providers.github"],
        MIDDLEWARE=["django.middleware.security.SecurityMiddleware", "django.contrib.sessions.middleware.SessionMiddleware", "django.middleware.common.CommonMiddleware", "django.middleware.csrf.CsrfViewMiddleware", "django.contrib.auth.middleware.AuthenticationMiddleware", "django.contrib.messages.middleware.MessageMiddleware", "allauth.account.middleware.AccountMiddleware"],
        TEMPLATES=[{"BACKEND": "django.template.backends.django.DjangoTemplates", "DIRS": [str(Path(__file__).parent / "account_templates")], "APP_DIRS": True, "OPTIONS": {"context_processors": ["django.template.context_processors.request", "django.contrib.auth.context_processors.auth", "django.contrib.messages.context_processors.messages", "server.account_views.features"]}}],
        AUTHENTICATION_BACKENDS=["django.contrib.auth.backends.ModelBackend", "allauth.account.auth_backends.AuthenticationBackend"],
        AUTH_PASSWORD_VALIDATORS=[{"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"}, {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 12}}, {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"}, {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"}],
        ACCOUNT_LOGIN_METHODS={"email", "username"}, ACCOUNT_SIGNUP_FIELDS=["email*", "username*", "password1*", "password2*"],
        ACCOUNT_FORMS={"login": "server.account_forms.ChessleafLoginForm"},
        ACCOUNT_EMAIL_VERIFICATION="optional" if email_ready else "none", ACCOUNT_UNIQUE_EMAIL=True,
        ACCOUNT_SESSION_REMEMBER=True, ACCOUNT_RATE_LIMITS={"legacy_import": "5/15m/user,10/15m/ip"},
        # Render's public edge overwrites this Cloudflare header. Do not trust
        # arbitrary forwarding headers on local or other hosted installations.
        ALLAUTH_TRUSTED_CLIENT_IP_HEADER="CF-Connecting-IP" if os.environ.get("RENDER") == "true" else None,
        ACCOUNT_ADAPTER="server.account_adapters.ChessleafAccountAdapter", SOCIALACCOUNT_ADAPTER="server.account_adapters.ChessleafSocialAccountAdapter",
        SOCIALACCOUNT_AUTO_SIGNUP=True, SOCIALACCOUNT_EMAIL_AUTHENTICATION=False, SOCIALACCOUNT_EMAIL_AUTHENTICATION_AUTO_CONNECT=False,
        SOCIALACCOUNT_EMAIL_REQUIRED=True, SOCIALACCOUNT_LOGIN_ON_GET=False, SOCIALACCOUNT_QUERY_EMAIL=True, SOCIALACCOUNT_STORE_TOKENS=False,
        SOCIALACCOUNT_PROVIDERS=providers, GOOGLE_AUTH_ENABLED=google, GITHUB_AUTH_ENABLED=github, CHESSLEAF_EMAIL_READY=email_ready,
        LOGIN_URL="/api/accounts/login/", LOGIN_REDIRECT_URL="/", ACCOUNT_LOGOUT_REDIRECT_URL="/api/accounts/login/", ACCOUNT_SIGNUP_REDIRECT_URL="/",
        SESSION_ENGINE="django.contrib.sessions.backends.db", SESSION_COOKIE_NAME="__Host-chessleaf-account" if secure else "chessleaf-account", SESSION_COOKIE_AGE=30 * 86400,
        SESSION_COOKIE_SECURE=secure, SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax", SESSION_COOKIE_PATH="/",
        CSRF_COOKIE_NAME="__Host-chessleaf-csrf" if secure else "chessleaf-csrf", CSRF_COOKIE_SECURE=secure, CSRF_COOKIE_SAMESITE="Lax",
        SECURE_PROXY_SSL_HEADER=("HTTP_X_FORWARDED_PROTO", "https"), USE_TZ=True, TIME_ZONE="UTC", LANGUAGE_CODE="en",
        EMAIL_BACKEND="django.core.mail.backends.smtp.EmailBackend" if email_ready else "django.core.mail.backends.dummy.EmailBackend",
        EMAIL_HOST=os.environ.get("EMAIL_HOST", ""), EMAIL_PORT=int(os.environ.get("EMAIL_PORT", "587")), EMAIL_USE_TLS=True,
        EMAIL_HOST_USER=os.environ.get("EMAIL_HOST_USER", ""), EMAIL_HOST_PASSWORD=os.environ.get("EMAIL_HOST_PASSWORD", ""),
        DEFAULT_FROM_EMAIL=os.environ.get("DEFAULT_FROM_EMAIL", "Chessleaf <noreply@chessleaf.onrender.com>"),
        LOGGING={"version": 1, "disable_existing_loggers": False, "handlers": {"console": {"class": "logging.StreamHandler"}}, "loggers": {"django.security": {"handlers": ["console"], "level": "WARNING", "propagate": False}}},
    )
    django.setup()
    logging.getLogger("uvicorn.access").addFilter(AccountAccessFilter())
    from django.core.management import call_command
    call_command("migrate", interactive=False, verbosity=0)


def application():
    from django.core.asgi import get_asgi_application
    return get_asgi_application()


def cookie_name():
    from django.conf import settings
    return settings.SESSION_COOKIE_NAME


def lookup(cookie: str):
    if not cookie or len(cookie) > 128:
        return None
    from django.contrib.auth import get_user
    from django.contrib.sessions.backends.db import SessionStore
    from django.db import connections
    try:
        user = get_user(SimpleNamespace(session=SessionStore(session_key=cookie)))
        if not user.is_authenticated or not user.is_active:
            return None
        return {"id": str(user.pk), "username": user.get_username(), "name": user.get_full_name() or user.get_username(), "email": user.email}
    finally:
        connections.close_all()


def sign_out(cookie: str):
    from django.contrib.sessions.backends.db import SessionStore
    from django.db import connections
    try:
        SessionStore(session_key=cookie).delete()
    finally:
        connections.close_all()
