"""A persistent local CA and renewable LAN server identity; never install trust."""
from __future__ import annotations

import argparse
import csv
import ipaddress
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response


def local_names() -> tuple[list[str], list[str]]:
    """Discover all Windows interface addresses, not only the default route."""
    names = sorted({"localhost", socket.gethostname().lower(), socket.getfqdn().lower()})
    addresses = {"127.0.0.1"}
    candidates = set()
    for name in names:
        try:
            candidates.update(item[4][0] for item in socket.getaddrinfo(name, None, socket.AF_INET))
        except socket.gaierror:
            pass
    if os.name == "nt":
        result = subprocess.run([
            "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
            "Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Select-Object -ExpandProperty IPAddress",
        ], check=True, capture_output=True, text=True)
        candidates.update(result.stdout.split())
    else:
        try:
            result = subprocess.run(["ip", "-j", "-4", "addr", "show"], check=True, capture_output=True, text=True)
            for interface in json.loads(result.stdout):
                candidates.update(address["local"] for address in interface.get("addr_info", []))
        except (OSError, subprocess.CalledProcessError):
            pass
    for value in candidates:
        address = ipaddress.IPv4Address(value)
        if address.is_private and not address.is_loopback and not address.is_link_local:
            addresses.add(str(address))
    return names, sorted(addresses)


def _private_directory(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if os.name == "nt":
        # chmod does not restrict Windows access. Remove inherited ACLs before
        # any key is written and grant only the current Windows user's SID.
        identity = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"], check=True, capture_output=True, text=True)
        sid = next(csv.reader([identity.stdout.strip()]))[1]
        subprocess.run(["icacls", str(directory), "/inheritance:r", "/grant:r", f"*{sid}:(OI)(CI)F"],
                       check=True, capture_output=True)
    else:
        directory.chmod(0o700)


def _write(path: Path, value: bytes) -> None:
    temporary = path.with_name(path.name + "." + secrets.token_hex(8) + ".tmp")
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(value)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _key_bytes(key: rsa.RSAPrivateKey) -> bytes:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())


def _usage(ca: bool) -> x509.KeyUsage:
    return x509.KeyUsage(digital_signature=True, content_commitment=False, key_encipherment=not ca,
                         data_encipherment=False, key_agreement=False, key_cert_sign=ca, crl_sign=ca,
                         encipher_only=None, decipher_only=None)


def ensure_certificates(data_dir: Path, names: list[str] | None = None,
                        addresses: list[str] | None = None, *, now: datetime | None = None) -> tuple[Path, Path, Path]:
    """Reuse the CA, renew the leaf for new addresses or within 30 days of expiry."""
    now = now or datetime.now(timezone.utc)
    if names is None or addresses is None:
        discovered_names, discovered_addresses = local_names()
        names = names if names is not None else discovered_names
        addresses = addresses if addresses is not None else discovered_addresses
    names = sorted({"localhost", *names})
    addresses = sorted({"127.0.0.1", *addresses})
    directory = Path(data_dir) / "tls"
    _private_directory(directory)
    ca_key_path, ca_path = directory / "ca-key.pem", directory / "ca.crt"
    key_path, cert_path = directory / "server-key.pem", directory / "server.pem"
    if ca_key_path.exists() != ca_path.exists():
        raise RuntimeError("The local CA is incomplete. Restore its backup or remove the tls folder and trust a new CA on your devices.")
    if ca_path.exists():
        ca_key = serialization.load_pem_private_key(ca_key_path.read_bytes(), password=None)
        ca = x509.load_pem_x509_certificate(ca_path.read_bytes())
        ca.verify_directly_issued_by(ca)
        if ca_key.public_key() != ca.public_key():
            raise RuntimeError("The local CA key does not match its certificate.")
        if ca.not_valid_after_utc <= now + timedelta(days=30):
            raise RuntimeError("The local CA is expiring. Create a new CA and trust it on your devices.")
    else:
        ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Chessleaf local library CA")])
        ca = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
              .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
              .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=3650))
              .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
              .add_extension(_usage(True), critical=True)
              .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
              .sign(ca_key, hashes.SHA256()))
        _write(ca_key_path, _key_bytes(ca_key))
        _write(ca_path, ca.public_bytes(serialization.Encoding.PEM))
    expected = x509.SubjectAlternativeName([
        *(x509.DNSName(name) for name in names),
        *(x509.IPAddress(ipaddress.ip_address(address)) for address in addresses),
    ])
    try:
        leaf = x509.load_pem_x509_certificate(cert_path.read_bytes())
        key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
        leaf.verify_directly_issued_by(ca)
        sans = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        if (leaf.not_valid_after_utc > now + timedelta(days=30) and leaf.not_valid_before_utc <= now
                and set(expected).issubset(set(sans)) and key.public_key() == leaf.public_key()):
            return cert_path, key_path, ca_path
    except (OSError, ValueError, x509.ExtensionNotFound, TypeError, InvalidSignature):
        pass
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Chessleaf")]))
            .issuer_name(ca.subject).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(min(now + timedelta(days=365), ca.not_valid_after_utc))
            .add_extension(expected, critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(_usage(False), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
            .sign(ca_key, hashes.SHA256()))
    _write(key_path, _key_bytes(key))
    _write(cert_path, leaf.public_bytes(serialization.Encoding.PEM))
    return cert_path, key_path, ca_path


def create_tls_router(data_dir: Path) -> APIRouter:
    router = APIRouter()

    @router.get("/api/tls/ca.crt")
    def public_ca():
        path = Path(data_dir) / "tls" / "ca.crt"
        if not path.is_file():
            raise HTTPException(404, "Start Chessleaf with -Https to create its local certificate.")
        ca = x509.load_pem_x509_certificate(path.read_bytes())
        return Response(ca.public_bytes(serialization.Encoding.DER), media_type="application/x-x509-ca-cert",
                        headers={"Content-Disposition": 'attachment; filename="chessleaf-ca.crt"', "Cache-Control": "no-store"})

    return router


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    data = Path(os.environ.get("CHESSLEAF_DATA_DIR", str(Path(__file__).resolve().parents[1] / ".chessleaf")))
    names, addresses = local_names()
    cert, key, _ = ensure_certificates(data, names, addresses)
    print(f"Chessleaf: https://localhost:{args.port}", flush=True)
    if args.host == "0.0.0.0":
        for address in addresses:
            if address != "127.0.0.1":
                print(f"Phone: https://{address}:{args.port}", flush=True)
    print("On your phone, download /api/tls/ca.crt (accept the warning once), then trust the CA as described in README.md.", flush=True)
    import uvicorn
    uvicorn.run("server.app:app", host=args.host, port=args.port, ssl_certfile=str(cert), ssl_keyfile=str(key))


if __name__ == "__main__":
    main()
