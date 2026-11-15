"""Request-local library roots; copied explicitly into background scans."""
from contextvars import ContextVar
import os
from pathlib import Path

library_root: ContextVar[Path | None] = ContextVar("chessleaf_library_root", default=None)


def current_root(default: Path) -> Path:
    root = library_root.get()
    if root is None and os.environ.get("CHESSLEAF_ACCOUNTS") == "1":
        raise RuntimeError("An authenticated library context is required.")
    return root or default
