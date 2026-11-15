import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const base = "engine/stockfish-19.0.1/";
const packageRoot = new URL("../node_modules/stockfish/", import.meta.url);
const files = new Map([
  ["stockfish-19-lite-single.js", "bin/stockfish-19-lite-single.js"],
  ["stockfish-19-lite-single.wasm", "bin/stockfish-19-lite-single.wasm"],
  ["Copying.txt", "Copying.txt"],
  ["README.md", "README.md"],
]);
const source = `Stockfish.js 19.0.1, unmodified lite single-threaded build.
Stockfish.js copyright 2026 Chess.com, LLC. Port by Nathan Rugg.
Based on Stockfish by T. Romstad, M. Costalba, J. Kiiski, G. Linscott
and other contributors. Lite network by Chris Bao (sscg13).
GPL-3.0. No warranty. See Copying.txt alongside this file.

Corresponding source and build instructions:
https://github.com/nmrugg/stockfish.js/tree/v19.0.1
https://github.com/nmrugg/stockfish.js/archive/refs/tags/v19.0.1.tar.gz
Build: npm run build-single-lite (Emscripten version in upstream README).
Credits: https://github.com/nmrugg/stockfish.js/blob/v19.0.1/AUTHORS

Chessleaf's source is AGPL-3.0-or-later. Engine files are installed by npm,
served unchanged, and are not stored in Chessleaf's git repository.
`;

function contents(name: string) {
  return name === "SOURCE.txt"
    ? source
    : readFileSync(fileURLToPath(new URL(files.get(name)!, packageRoot)));
}

/** Serve the same small, adjacent JS/WASM pair in development and production. */
export function engineAssets(): Plugin {
  return {
    name: "chessleaf-engine-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split("?")[0];
        const name = path?.startsWith(`/${base}`)
          ? path.slice(base.length + 1)
          : "";
        if (!(files.has(name) || name === "SOURCE.txt")) return next();
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        res.setHeader(
          "Content-Type",
          name.endsWith(".wasm")
            ? "application/wasm"
            : name.endsWith(".js")
              ? "text/javascript"
              : "text/plain; charset=utf-8",
        );
        res.end(req.method === "HEAD" ? undefined : contents(name));
      });
    },
    generateBundle() {
      for (const name of [...files.keys(), "SOURCE.txt"])
        this.emitFile({
          type: "asset",
          fileName: base + name,
          source: contents(name),
        });
    },
  };
}
