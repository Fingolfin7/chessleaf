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

## Other dependencies

Chessleaf uses React (MIT), Vite (MIT), chess.js (BSD-2-Clause), PyMuPDF/MuPDF (AGPL-3.0 or commercial upstream terms), python-chess (GPL-3.0-or-later), OpenCV (Apache-2.0), ONNX Runtime (MIT), FastAPI (MIT), Uvicorn (BSD-3-Clause), NumPy (BSD-3-Clause), and Pillow (MIT-CMU). Their complete notices are provided by their installed distributions. This prototype's source is distributed under AGPL-3.0-or-later; see LICENSE.

No ownership is claimed over books uploaded by readers or artwork extracted from those books. Those files remain local application data and are excluded from source control.

The optional local passage-reading backup uses RapidOCR ONNX Runtime (Apache-2.0 upstream project, including its packaged OCR model notices) and its installed dependency distributions. Credential protection uses cryptography (Apache-2.0/BSD dual terms) and, on Windows, the operating system's DPAPI. HTTPX supplies provider transport. Consult installed package license/model files for their complete notices.
