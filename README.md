<p align="center"><img src="public/leaf.svg" width="56" alt=""></p>
<h1 align="center">Chessleaf</h1>
<p align="center"><strong>Stay in the book. Play on the page.</strong></p>
<p align="center">An interactive reader for your chess books, with the diagrams’ original pieces and printing.</p>

<p align="center"><a href="https://chessleaf.onrender.com">Open Chessleaf ↗</a> · Create an account for your own library</p>

![Moving the printed knight and pawns directly on an original Chessleaf study page](docs/chessleaf-demo.gif)

<p align="center"><sub>Actual reader capture: Ng5, …d5, exd5. The study page was created for this demonstration.</sub></p>

Open a book and move its printed pieces. Follow the author’s variations, explore your own, and ask Stockfish for a second opinion without leaving the page. Chessleaf recovers the board and piece artwork from the book itself, including shaded squares and unusual printing.

This is an early working prototype. Recognition can be wrong; the position editor and passage review keep those readings visible and correctable.

## A reading desk, with a chessboard inside

<p align="center"><img src="docs/chessleaf-overview.svg" width="860" alt="A printed book diagram becomes a playable board: follow the author's lines, explore your own, and ask Stockfish for a second opinion."></p>

| | |
|---|---|
| **Your books** | PDF, scanned PDF, EPUB, and DRM-free MOBI. Reopen books from your library. |
| **The book’s own pieces** | Drag or tap pieces on the printed diagram. Enlarge a board for touch, undo, or return to the original position. |
| **Follow the author** | Select a passage and review its main line and sidelines before saving a link. Algebraic, figurine, and older descriptive notation are supported, with limitations. |
| **Explore your own line** | Branching analysis is saved against the diagram and its starting position. Failed saves remain queued on the device for retry. |
| **An optional second opinion** | Stockfish 19 runs in your browser. Evaluation, depth, suggested moves, and a bar beside the enlarged board. Off until you choose it. |
| **Phone and laptop** | Install the PWA. A hosted library shares books, saved work, and reading position across signed-in devices. |

## Start locally

Install **Python 3.13+** and **Node 22+**, then run:

```powershell
.\run.ps1
```

The launcher creates the Python environment, installs dependencies, builds the frontend, and opens **http://localhost:8766**. Choose **Open a book**. Uploads are limited to 100 MB; local books and saved work live in the ignored `.chessleaf` directory.

```powershell
.\run.ps1 -Book 'C:\path\to\book.pdf' -Page 19
.\run.ps1 -Lan                     # Read on the same Wi-Fi
.\run.ps1 -Lan -Https              # Install on a phone using local HTTPS
```

For macOS/Linux or manual startup:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
npm ci
npm run build
uvicorn server.app:app --host 127.0.0.1 --port 8766
```

The local server has one shared library and assumes a trusted computer/network. Its pairing code protects model settings; it does not add separate book accounts. See [local phone installation and certificate setup](docs/local-network.md).

## Pick up on another device

See [Chessleaf for Android](android-app/README.md) to build the native debug APK.

A hosted installation uses **Render for the app, Neon for accounts and saved records, and a private S3 bucket for uploaded books and corrected artwork**. Anyone can create an account; each account has its own books, annotations, reading position, and model connections. Sign in to the same account on your phone and laptop. Your laptop can be switched off.

Sign in with a username or email and password. Google and GitHub sign-in are also supported when the server owner configures those providers. Connect additional sign-in methods through **Settings → Manage account**; matching email addresses never silently combine accounts. Email password recovery requires an email service configured by the server owner.

Books, confirmed passages, corrections, analysis, and reading position are saved on the server. Reopen a book through **Your books**, or reload the app, to load the latest saved work. The reading place advances after a page finishes loading. This supports moving between devices; simultaneous edits to the same analysis use the last save, rather than merging competing branches automatically.

The PWA caches its interface and Stockfish after first use. While reading online, choose **Download pages** to save up to ten pages starting at the current page. Open Chessleaf offline to read the downloaded pages and play their recognized diagrams. Moves made in the downloaded reader are temporary, and its reading place is saved on this device. Downloading another range in the same book replaces that book's previous download. **Remove download** frees the device copy. Hosted downloads open under the browser's last signed-in account and are hidden after sign-out.

Render’s free service sleeps when idle and can take about a minute to wake. Generated recognition caches are rebuilt after a restart. Neon and Render can use free plans. S3 has usage-based storage and request charges.

Deployment configuration and recovery details are in [the hosting guide](docs/hosting.md). GitHub Pages alone cannot run the Python rendering and recognition backend.

## Models are optional

Diagram recognition uses an ONNX model on the server. Local OCR and deterministic notation parsing provide a backup for passage reading. For richer passages, connect an independent API key or use the Codex device sign-in in **Settings**.

When you explicitly ask a model to read a passage, Chessleaf sends the selected image crops, any text you entered, and the starting position. It does not send the whole book. Model results are replayed for legality and shown for review, including uncertain variation starts. Legal moves alone do not establish a faithful transcription.

Provider credentials are encrypted on the server and are never placed in browser storage. Hosted credentials use an encryption key held separately in Render secrets. Chessleaf does not inherit credentials from Autumn or the desktop coding agent. No model login or paid inference is required for ordinary reading or Stockfish.

## Where it still needs care

- Coarse scans, unusual piece fonts, board orientation, and the side to move can be misread. Correct the position before relying on analysis.
- Castling and en passant rights are not inferred from print. Repair suggestions and automatic variation starts need review.
- Passage linking starts with your selection. Fully automatic association across an entire book remains research work.
- Uploads, diagram corrections, passage linking, and analysis saves require a reachable library.
- Desktop Chrome and phone emulation are covered; physical-phone and Safari behavior still need broader testing.

## Develop and verify

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q
npm run build
npx playwright test --config playwright.board.config.ts
npx playwright test --config playwright.linking.config.ts
npx playwright test --config playwright.pwa.config.ts
npx playwright test --config playwright.accounts.config.ts
```

Use `npm run dev` with a backend on port 8766 for Vite development. Browser tests use separate ports and temporary data directories. Reader tests use `CHESSLEAF_TEST_BOOK` when provided; private books and recovered artwork are never committed. `CHESSLEAF_PYTHON` selects the test interpreter, and `CHESSLEAF_PORT_OFFSET` moves test ports. The optional Postgres recovery test uses `CHESSLEAF_TEST_DATABASE_URL` and an isolated temporary schema.

The browser engine is the pinned single-threaded Stockfish lite build. Its JavaScript/WASM files are copied during the build and load only when enabled; no CDN or cross-origin isolation is required. Recognition uses `@scoriiu/fenshot`. See [third-party notices](THIRD_PARTY_NOTICES.md), [design notes](DESIGN.md), and [the development handoff](HANDOFF.md).

## License

Chessleaf is licensed under **AGPL-3.0-or-later**. Stockfish is GPL-licensed; its notices and source information ship with the engine assets. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
