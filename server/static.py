"""The built reader, served so that a rebuild is noticed and the engine loads.

Entry points are revalidated on every visit, including the service worker,
so an installed app never keeps pointing at files a rebuild has replaced.
WebAssembly gets its proper type whatever the Windows registry says.
"""
from pathlib import Path

from fastapi.staticfiles import StaticFiles


class ReaderStaticFiles(StaticFiles):
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if path in {"", ".", "index.html", "sw.js", "manifest.webmanifest"}:
            response.headers["Cache-Control"] = "no-cache"
        return response

    def file_response(self, full_path, stat_result, scope, status_code=200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        if Path(full_path).suffix.lower() == ".wasm":
            response.headers["content-type"] = "application/wasm"
        return response
