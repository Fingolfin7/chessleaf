# Chessleaf

Chess books, brought to life. A first prototype of a reader where you drag the printed pieces directly inside the book's diagrams. The board's hatch pattern and piece artwork are recovered from the page, rather than replaced with a stock chess theme.

## Run on Windows

Requires Python 3.13+ and Node 22+ (tested with Python 3.13 and Node 25). From this directory:

```powershell
.\run.ps1
```

The launcher creates its Python environment, installs or updates dependencies, builds the reader, and serves it at http://localhost:8766. Open a PDF, EPUB, or DRM-free MOBI with **Open a book**. Uploads are limited to 100 MB. Books and generated assets stay in this computer's ignored `.chessleaf` directory. Diagram recognition and backup OCR run locally. If you connect a model and ask it to read a passage, only the selected image crops, human-entered context, and printed starting position are sent to that provider. A server instance has one shared local library, without user accounts; run it on your own computer or trusted network.

To open a particular local book initially:

```powershell
.\run.ps1 -Book 'C:\path\to\book.pdf'
```

Add `-Page 19` to start at PDF page 19, for example. The launcher remembers the configured book locally; the reader reopens your last book and page. Uploaded books begin at page 1. `CHESSLEAF_DEMO_PAGE` provides the corresponding zero-based initial page index when starting Uvicorn directly.

For a phone on the same Wi-Fi:

```powershell
.\run.ps1 -Lan
```

Visit `http://<computer-wifi-ip>:8766` on the phone. Network/client isolation and Windows firewall settings can affect reachability. Enlarge a diagram with **Explore diagram** or **Enlarge** for comfortable touch targets. Both finger dragging and tap-piece/tap-destination are supported. The page can scroll normally outside the pieces.

## What works

- PDF page rendering, including image-only scans; stable-layout rendering of EPUB and MOBI.
- Automatic discovery of bordered, upright printed diagrams using their grid pattern, then per-square ONNX recognition.
- In-place legal chess moves, captures, explicit promotion choice when matching artwork is available, undo, reset, keyboard controls, and enlargement without losing the position.
- Exact original diagram image before moving and after reset. After a move, reconstructed backgrounds and transparent scanned piece cutouts maintain the book's style.
- **Follow a line** reads pasted notation excerpts in algebraic, figurine, and common English descriptive notation (`P-K4`, `Kt-KB3`, captures, castling, promotion). Verified main lines and parenthesized variations are clickable. Ambiguities stop that branch rather than being guessed.
- **Link passage** lets you select up to eight ordered rectangular regions with a mouse or finger, review a transcription and branching move tree, and save its association to the printed diagram. Saved highlights reopen the linked moves; the docked navigator remains available with an enlarged board.

## Model-first passage reading

Open **Settings** and choose **ChatGPT / Codex** or **OpenAI API key**. Complete device-code sign-in yourself, or enter your own API key. Save your connection choice and model name (default `gpt-6-luna`). Availability depends on the chosen account/provider; a name in settings does not establish entitlement. This adapts AutumnWeb's connection flow, with independent Chessleaf credentials.

Select a diagram, choose **Link passage**, draw around the associated text, and choose **Review passage**. With a connected provider, the original image crops go directly to the model; there is no intermediate OCR pass. Only text you actually type/edit is included as extra context. The returned transcription remains visible and editable before saving.

The server independently checks the graph, exact source-move fragments, distinct printed occurrences, and move legality from the printed position. Every resulting FEN is computed locally; a model cannot supply replacement positions. Rejected moves and descendants are withheld. Ambiguous mainline groups are withheld rather than ordered arbitrarily. These checks do not prove a model transcribed a scan faithfully, so compare the review with the original passage.

If the request fails, the selected connection is unavailable, or you choose **Use local backup**, RapidOCR and the deterministic parser run locally. No alternate paid provider is selected automatically. Local OCR is slower and figurines are often misread; edit the transcription or paste the notation when necessary. The first OCR run initializes packaged local models without downloading models at request time.

Provider credentials are encrypted on the server (Windows DPAPI; a private Fernet key on other systems) and are never returned to the browser. Model/settings routes require a separate paired-browser token. Open Settings from `localhost` on the laptop to get the pairing code; enter it in Settings on your phone. This grants that browser access to the configured model connection. The phone keeps this pairing token in session storage, not the API key or OAuth tokens.

## Current limits

This is the artwork/interaction proof, not a finished universal chess OCR reader. Recognition assumes White at the bottom and looks for square borders. Skewed photos, borderless diagrams, unusual fonts, dense positions, and damaged scans need more validation. Low-confidence readings must be checked against the page. There is not yet a position correction editor.

Whose turn it is is inferred only when check establishes it; otherwise White is a starting assumption and the **To move** control must match the book. Castling rights and en passant are not recovered from static diagrams. Piece cutouts can retain scan artefacts. Matching art is pooled across the current page; a promotion requiring unseen artwork is blocked with an explanation.

Source association is manual: choose the diagram and select the related passages in reading order. Automatic whole-book association, semantic matching across distant pages, whole-book artwork collection, engine analysis, and cloud/device sync are future work. The local parser is conservative and cannot reliably infer prose-based jumps to earlier positions. EPUB/MOBI use a stable rendered layout in this prototype rather than adjustable reader typography. Protected files are unsupported. Authentication and provider transports have mocked coverage; a real account login/model inference still needs user testing.

## Development and checks

```powershell
.\.venv\Scripts\python -m pip install -r requirements-dev.txt
.\.venv\Scripts\python -m pytest
npm run build
npx playwright test --config playwright.board.config.ts
npx playwright test --config playwright.reader.config.ts
npx playwright test --config playwright.linking.config.ts
```

Reader end-to-end tests use `CHESSLEAF_TEST_BOOK` when available and otherwise skip the private-book checks. No test book or extracted book artwork is included in source control. The board component tests use synthetic test artwork.

For frontend development, start `uvicorn server.app:app --port 8766` in the venv and `npm run dev`; Vite proxies `/api` to the reader backend. Production/local packaged use serves `dist` and the API from one port.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for recognition-model attribution and dependency licensing considerations.
