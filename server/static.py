"""Static output with a stable WASM MIME type, independent of Windows registry."""
from pathlib import Path

from fastapi.staticfiles import StaticFiles


class ReaderStaticFiles(StaticFiles):
    def file_response(self, full_path, stat_result, scope, status_code=200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        if Path(full_path).suffix.lower() == ".wasm":
            response.headers["content-type"] = "application/wasm"
        return response
