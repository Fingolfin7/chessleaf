"""Small JSON files kept beside each book: artwork, corrections, analysis."""
from __future__ import annotations

import json
import os
from pathlib import Path
import secrets
import threading

_LOCK = threading.RLock()


def read_json(path: Path, default):
    """Return stored data, or ``default`` when the file is absent or damaged."""
    with _LOCK:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default


def write_json(path: Path, data) -> None:
    """Replace the file in one step so a crash never leaves half a record."""
    temporary = path.with_name(path.name + "." + secrets.token_hex(8) + ".tmp")
    with _LOCK:
        try:
            with temporary.open("w", encoding="utf-8") as stream:
                json.dump(data, stream, ensure_ascii=False)
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def update_json(path: Path, default, change):
    """Read, change, and write under one lock; ``change`` returns the new value."""
    with _LOCK:
        data = change(read_json(path, default))
        write_json(path, data)
        return data
