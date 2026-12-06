# Third-party notices

## Recognition models

Chessleaf uses its own compact PieceNet model (`models/piecenet-compact.onnx`) for piece recognition and silhouettes. The [training and export notes](HANDOFF.md#model-and-validation) record the inputs and tooling.

### Piece art used to train PieceNet

PieceNet learned from synthetic diagrams drawn with the piece sets and chess fonts below, and from boards hand-labelled in privately owned books. None of this art, and nothing from those books, is shipped with Chessleaf or stored in this repository; only the trained weights are. Whether a licence's share-alike or non-commercial terms reach trained weights is unsettled. The sources are listed here to credit their authors. Chessleaf is a non-commercial project.

**Lichess piece sets**, from [`lichess-org/lila`](https://github.com/lichess-org/lila/tree/master/public/piece), with authors and licences as listed in lila's [COPYING.md](https://github.com/lichess-org/lila/blob/master/COPYING.md):

| Sets | Author(s) | Licence |
| --- | --- | --- |
| cburnett | Colin M.L. Burnett | GPLv2+ |
| merida | Armando Hernandez Marroquin | GPLv2+ |
| mpchess | Maxime Chupin | GPLv3+ |
| pirouetti | pirouetti | AGPLv3+ |
| governor, kosal | lila authors | AGPLv3+ (lila's default) |
| chessnut | Alexis Luengas | Apache 2.0 |
| celtic, fantasy, spatial | Maurizio Monge | MIT |
| rhosgfx | RhosGFX | CC0 1.0 |
| firi | James Faure | CC BY 4.0 |
| kiwen-suwi | neverRare | CC BY 4.0 |
| papercut | Nikolay Anzarov | CC BY 4.0 |
| totoy | Kosal Sen | CC BY 4.0 |
| cardinal, dubrovny, fresca, gioco, icpieces, maestro, staunty, tatiana | sadsnake1 | CC BY-NC-SA 4.0 |
| anarcandy | caderek | CC BY-NC-SA 4.0 |
| caliente | avi | CC BY-NC-SA 4.0 |
| california | Jerry S. | CC BY-NC-SA 4.0 |
| chessboart | Michał Fudalej / ChessboArt | CC BY-NC-SA 4.0 |
| cooke | fejfar | CC BY-NC-SA 4.0 |
| horsey | cham, michael1241 | CC BY-NC-SA 4.0 |
| minimal-warmth | blunder_reign | CC BY-NC-SA 4.0 |
| xkcd | Randall Munroe | CC BY-NC-SA 2.5 |
| alpha | Eric Bentzen | Free for personal, non-commercial use |
| chess7 | Style-7 | Freeware |
| companion | David L. Brown | Freeware |
| leipzig | Armando Hernandez Marroquin | Freeware |
| shahi-ivory-brown | Tamer Karatekin | Şahî Chess & Shatranj Font License v1.0 |
| reillycraig | Reilly Craig | Not stated |
| riohacha | Not stated | Not stated |

**Chess fonts:**

- [Open Chess Font](https://github.com/joshwalters/open-chess-font), by Josh Walters after Colin M.L. Burnett's pieces, under CC BY-SA 3.0.
- [Open Chess Font Fairy](https://github.com/samboy/OpenChessFontFairy), by Josh Walters and Sam Trenholme after Colin M.L. Burnett and others, under CC BY-SA 3.0.
- Chess 7, Chess Adventurer, Chess Alpha, Chess Alpha 2, Chess Berlin, Chess Cases, Chess Kingdom, Chess Leipzig, Chess Lucena, Chess Mark, Chess Marroquin, Chess Maya, Chess Merida, Chess Millennia-D, Chess Motif, Chess Piece, Chess Plain, Chess Usual, Hastings and Traveller Standard, from the [`mcroitor/chess-fonts`](https://github.com/mcroitor/chess-fonts) collection, which states no licence. They include fonts by Armando Hernandez Marroquin and Eric Bentzen, published as freeware (some for personal, non-commercial use only) through [En Passant's chess fonts page](https://www.enpassant.dk/chess/fonteng.htm).
- Chess (`cheq.ttf`), copyright 1991 Atech Software.

The reference tile reader and comparison tools use `chess-tiles-v2.onnx` from `@scoriiu/fenshot` 0.1.5, distributed by SORTINO LABS S.R.L. (Kibitzo) and installed with npm.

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

## Optional Stockfish engine

Chessleaf uses the unmodified lite single-threaded build of **Stockfish.js 19.0.1**, the WebAssembly port maintained by Nathan Rugg for Chess.com (Stockfish.js copyright 2026 Chess.com, LLC). Stockfish is by the Stockfish developers; the packaged loader credits Tord Romstad, Marco Costalba, Joona Kiiski, Gary Linscott and other contributors. The lite network is by Chris Bao (sscg13).

The engine and the `stockfish` npm distribution are **GPL-3.0**. Chessleaf is **AGPL-3.0-or-later**. The engine is provided without warranty. Recipients may redistribute it under its licence. The app bundles `bin/stockfish-19-lite-single.js` and `bin/stockfish-19-lite-single.wasm` unchanged from npm, alongside the package's `Copying.txt` and `README.md` and a generated `SOURCE.txt` with these source directions.

- [Exact corresponding source and build instructions](https://github.com/nmrugg/stockfish.js/tree/v19.0.1)
- [Download corresponding source](https://github.com/nmrugg/stockfish.js/archive/refs/tags/v19.0.1.tar.gz)
- [GPL version 3](https://github.com/nmrugg/stockfish.js/blob/v19.0.1/Copying.txt)
- [Contributors](https://github.com/nmrugg/stockfish.js/blob/v19.0.1/AUTHORS)

The installed engine's licence and source directions are also available from the engine row in the reader at `/engine/stockfish-19.0.1/SOURCE.txt`. Those distributing a Chessleaf build must keep the licence and equivalent access to the corresponding engine source available to recipients.

## Book processing and application runtime

| Package | License stated by the installed package |
| --- | --- |
| `mupdf` (MuPDF.js and WebAssembly) | AGPL-3.0-or-later. The package README also identifies upstream commercial licensing. |
| `@techstark/opencv-js` (OpenCV.js and WebAssembly) | Apache-2.0 |
| `onnxruntime-web` (ONNX Runtime Web and WebAssembly) | MIT |
| [ONNX Runtime Android 1.26.0](https://central.sonatype.com/artifact/com.microsoft.onnxruntime/onnxruntime-android/1.26.0) | MIT |
| Tauri 2 and its JS API, CLI, dialog, filesystem, and HTTP plugins | MIT OR Apache-2.0 |
| React, React DOM, and Vite | MIT |
| `chess.js` | BSD-2-Clause |

See the installed distributions for their full license texts and notices, and [LICENSE](LICENSE) for Chessleaf's source license.

Imported books and artwork extracted from them are user data and are excluded from the app bundle and source control.
