"""Synthetic local certificates only; no OS trust-store changes."""
import ipaddress
import os
from datetime import timedelta

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.x509.oid import ExtendedKeyUsageOID
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.tls import create_tls_router, ensure_certificates
from server.static import ReaderStaticFiles


def test_chain_sans_extensions_and_private_keys(tmp_path):
    cert_path, key_path, ca_path = ensure_certificates(tmp_path, ["reader-pc"], ["192.168.1.20", "10.0.0.2"])
    ca = x509.load_pem_x509_certificate(ca_path.read_bytes())
    leaf = x509.load_pem_x509_certificate(cert_path.read_bytes())
    ca.verify_directly_issued_by(ca)
    leaf.verify_directly_issued_by(ca)
    assert ca.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
    assert ca.extensions.get_extension_for_class(x509.KeyUsage).value.key_cert_sign
    assert not leaf.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
    assert ExtendedKeyUsageOID.SERVER_AUTH in leaf.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    sans = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert set(sans.get_values_for_type(x509.DNSName)) == {"localhost", "reader-pc"}
    assert set(sans.get_values_for_type(x509.IPAddress)) == {ipaddress.ip_address(value) for value in ["127.0.0.1", "192.168.1.20", "10.0.0.2"]}
    assert leaf.not_valid_after_utc - leaf.not_valid_before_utc < timedelta(days=398)
    key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    assert key.public_key() == leaf.public_key()
    if os.name != "nt":
        assert key_path.stat().st_mode & 0o777 == 0o600
        assert ca_path.parent.stat().st_mode & 0o777 == 0o700
    else:
        import subprocess
        acl = subprocess.check_output(["icacls", str(key_path)], text=True)
        assert "Everyone" not in acl and "BUILTIN\\Users" not in acl


def test_reuse_ca_and_leaf_then_regenerate_for_new_ip_and_expiry(tmp_path):
    cert, key, ca = ensure_certificates(tmp_path, ["reader"], ["192.168.1.20"])
    first = cert.read_bytes(), key.read_bytes(), ca.read_bytes(), (ca.parent / "ca-key.pem").read_bytes()
    ensure_certificates(tmp_path, ["reader"], ["192.168.1.20"])
    assert (cert.read_bytes(), key.read_bytes(), ca.read_bytes()) == first[:3]
    ensure_certificates(tmp_path, ["reader"], ["192.168.1.20", "192.168.1.21"])
    assert cert.read_bytes() != first[0]
    assert ca.read_bytes() == first[2]
    assert (ca.parent / "ca-key.pem").read_bytes() == first[3]
    previous = cert.read_bytes()
    ensure_certificates(tmp_path, ["reader", "reader.local"], ["192.168.1.20", "192.168.1.21"])
    assert cert.read_bytes() != previous
    assert ca.read_bytes() == first[2]
    leaf = x509.load_pem_x509_certificate(cert.read_bytes())
    previous = cert.read_bytes()
    ensure_certificates(tmp_path, ["reader"], ["192.168.1.20", "192.168.1.21"], now=leaf.not_valid_after_utc - timedelta(days=10))
    assert cert.read_bytes() != previous
    assert ca.read_bytes() == first[2]


def test_public_certificate_route_never_serves_a_key(tmp_path):
    app = FastAPI()
    app.include_router(create_tls_router(tmp_path))
    client = TestClient(app)
    assert client.get("/api/tls/ca.crt").status_code == 404
    _, _, ca = ensure_certificates(tmp_path, ["reader"], [])
    response = client.get("/api/tls/ca.crt")
    assert response.headers["content-type"] == "application/x-x509-ca-cert"
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-disposition"].endswith('"chessleaf-ca.crt"')
    assert x509.load_der_x509_certificate(response.content) == x509.load_pem_x509_certificate(ca.read_bytes())
    for name in ["ca-key.pem", "server-key.pem", "../ca-key.pem"]:
        assert client.get("/api/tls/" + name).status_code == 404


def test_frontend_entry_points_revalidate_even_for_304(tmp_path):
    for name in ["index.html", "sw.js", "manifest.webmanifest", "hashed.js"]:
        (tmp_path / name).write_text("test", encoding="utf-8")
    app = FastAPI()
    app.mount("/", ReaderStaticFiles(directory=tmp_path, html=True))
    client = TestClient(app)
    for path in ["/", "/index.html", "/sw.js", "/manifest.webmanifest"]:
        response = client.get(path)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-cache"
        unchanged = client.get(path, headers={"If-None-Match": response.headers["etag"]})
        assert unchanged.status_code == 304
        assert unchanged.headers["cache-control"] == "no-cache"
