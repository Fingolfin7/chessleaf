"""Small JSON files kept beside each book: artwork, corrections, analysis."""
from __future__ import annotations

import json
import os
from pathlib import Path
import secrets
import threading
import time
from .cloud import persist_record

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
            raw = json.dumps(data, ensure_ascii=False)
            persist_record(path, raw.encode("utf-8"))
            with temporary.open("w", encoding="utf-8") as stream:
                stream.write(raw)
            for attempt in range(6):
                try:
                    os.replace(temporary, path)
                    break
                except PermissionError:
                    # Windows refuses while a scanner or indexer has the file open.
                    if attempt == 5:
                        raise
                    time.sleep(.05 * (attempt + 1))
        finally:
            temporary.unlink(missing_ok=True)


def update_json(path: Path, default, change):
    """Read, change, and write under one lock; ``change`` returns the new value."""
    with _LOCK:
        data = change(read_json(path, default))
        write_json(path, data)
        return data
