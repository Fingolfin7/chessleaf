# Third-party notices

## Recognition model

Chessleaf uses the chess-tiles-v2.onnx model from @scoriiu/fenshot 0.1.5, distributed by SORTINO LABS S.R.L. (Kibitzo). The backend implements its own diagram detection and artwork recovery, and uses that package's trained tile classifier. The model is installed with npm; no user books or book artwork are bundled.

Upstream: https://github.com/scoriiu/fenshot
MIT License

Copyright (c) 2026 SORTINO LABS S.R.L. (kibitzo.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Optional browser engine

Chessleaf uses the unmodified lite single-threaded build of **Stockfish.js 19.0.1**, the WebAssembly port maintained by Nathan Rugg for Chess.com (Stockfish.js copyright 2026 Chess.com, LLC). Stockfish is by the Stockfish developers; the packaged loader credits Tord Romstad, Marco Costalba, Joona Kiiski, Gary Linscott and other contributors. The lite network is by Chris Bao (sscg13).

The engine and the `stockfish` npm distribution are **GPL-3.0**. Chessleaf remains **AGPL-3.0-or-later**. The engine is provided without warranty; recipients may redistribute it under its licence. Engine files are installed from npm, served unchanged from Chessleaf's own origin, and excluded from this repository. Only `bin/stockfish-19-lite-single.js` and `bin/stockfish-19-lite-single.wasm` are served, alongside the package's `Copying.txt` and `README.md` and a generated `SOURCE.txt` with these source directions.

- [Exact corresponding source and build instructions](https://github.com/nmrugg/stockfish.js/tree/v19.0.1)
- [Download corresponding source](https://github.com/nmrugg/stockfish.js/archive/refs/tags/v19.0.1.tar.gz)
- [GPL version 3](https://github.com/nmrugg/stockfish.js/blob/v19.0.1/Copying.txt)
- [Contributors](https://github.com/nmrugg/stockfish.js/blob/v19.0.1/AUTHORS)

The installed engine's licence and source directions are also available from the engine row in the reader at `/engine/stockfish-19.0.1/SOURCE.txt`. Those distributing a Chessleaf build must keep the licence and equivalent access to the corresponding engine source available to recipients.

## Other dependencies

Chessleaf uses React (MIT), Vite (MIT), chess.js (BSD-2-Clause), PyMuPDF/MuPDF (AGPL-3.0 or commercial upstream terms), python-chess (GPL-3.0-or-later), OpenCV (Apache-2.0), ONNX Runtime (MIT), FastAPI (MIT), Uvicorn (BSD-3-Clause), NumPy (BSD-3-Clause), and Pillow (MIT-CMU). Their complete notices are provided by their installed distributions. This prototype's source is distributed under AGPL-3.0-or-later; see LICENSE.

No ownership is claimed over books uploaded by readers or artwork extracted from those books. Those files remain local application data and are excluded from source control.

The optional local passage-reading backup uses RapidOCR ONNX Runtime (Apache-2.0 upstream project, including its packaged OCR model notices) and its installed dependency distributions. Credential protection uses cryptography (Apache-2.0/BSD dual terms) and, on Windows, the operating system's DPAPI. HTTPX supplies provider transport. Consult installed package license/model files for their complete notices.
