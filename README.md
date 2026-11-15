# Chessleaf

Chess books, brought to life. A first prototype of a reader where you drag the printed pieces directly inside the book's diagrams. The board's hatch pattern and piece artwork are recovered from the page, rather than replaced with a stock chess theme.

## Run on Windows

Requires Python 3.13+ and Node 22+ (tested with Python 3.13 and Node 25). From this directory:

```powershell
.\run.ps1
```

The launcher creates its Python environment, installs or updates dependencies, builds the reader, and serves it at http://localhost:8766. Open a PDF, EPUB, or DRM-free MOBI with **Open a book**; books opened before are listed under **Your books** and reopen without uploading. Uploads are limited to 100 MB. Books and generated assets stay in this computer's ignored `.chessleaf` directory. Diagram recognition and backup OCR run locally. If you connect a model and ask it to read a passage, only the selected image crops, human-entered context, and printed starting position are sent to that provider. A server instance has one shared local library, without user accounts; run it on your own computer or trusted network.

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

## Install Chessleaf

On the PC, open `http://localhost:8766` in Chrome or Edge, then choose **Install Chessleaf** in Settings or Your books when offered (or the browser's install action). The installed app opens in its own window. Plain HTTP LAN addresses are not secure contexts and cannot run the service worker; for phone installation, start HTTPS:

```powershell
.\run.ps1 -Lan -Https
# run.bat -Lan -Https forwards the same options. Use -Port to change 8766.
```

The launcher prints the phone's `https://<computer-ip>:8766` addresses. On first use it creates a local certificate authority (CA) in the ignored `.chessleaf/tls/` folder, or `CHESSLEAF_DATA_DIR/tls/` when configured. `ca-key.pem` is the private CA key; `ca.crt` is its public certificate. `server-key.pem` and `server.pem` are the server identity. The CA is reused for ten years; the server certificate lasts at most 365 days and is renewed within 30 days of expiry or when a hostname/private IPv4 address is added. Restart after a network address changes. A stable Wi-Fi address (DHCP reservation) keeps the installed app pointing at the PC.

Trust the CA once on each phone, on your own trusted Wi-Fi:

1. Visit `https://<computer-ip>:8766/api/tls/ca.crt`. Accept the initial browser certificate warning to download **chessleaf-ca.crt**. This route serves only the public certificate. You can also transfer `.chessleaf/tls/ca.crt` from the PC directly if the browser will not download it.
2. **Android:** open Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → **CA certificate**, then select the download and confirm with your device PIN. Names vary by manufacturer; see [Google's certificate instructions](https://support.google.com/pixelphone/answer/2844832?hl=en). Reopen the HTTPS address in Chrome and check that the certificate warning is gone. Choose **Install Chessleaf** in Settings, or Chrome's **Add to Home screen / Install app**.
3. **iPhone/iPad:** download in Safari, allow the profile, then open Settings → General → VPN & Device Management (or **Profile Downloaded**) and install it. Then Settings → General → About → Certificate Trust Settings → enable full trust for **Chessleaf local library CA**. [Apple requires this separate trust step](https://support.apple.com/en-ie/102390). Reopen the HTTPS address in Safari without a certificate warning, tap **Share**, then **Add to Home Screen** (enable **Open as Web App** if offered).

Anyone holding the CA private key could impersonate sites to a device that trusts it, so the key stays on the PC. The TLS folder is restricted to your Windows user (0700 directory / 0600 files on Unix); no key is served over HTTP or installed into any trust store by the launcher. Keep it private, including in backups. If you stop using this CA or suspect its key was copied, remove **Chessleaf local library CA** from the devices' trusted certificates. Deleting/replacing the TLS folder creates a different CA that must be trusted again. On the PC, continuing to use HTTP `localhost` avoids needing to trust this CA there; HTTPS `localhost` uses the same pairing flow once its CA is trusted.

The installed app caches its interface and icons; it can show a friendly **can't reach your library** message and **Retry** when the PC is off or unreachable. Books, page images and `/api/` responses are never cached by the service worker: reading, uploads, settings, and model requests still need the running PC on the same network. Engine workers and WASM, if used, are cached after first use. After a rebuild, the next online opening loads the new interface; worker updates wait until existing app windows/tabs close. Vite development mode does not register a worker.

Pairing stays in **session storage**. A phone may need to be paired again after the installed app closes; HTTP and HTTPS also have separate browser storage. Installation does not change access controls or add accounts.

## What works

- PDF page rendering, including image-only scans; stable-layout rendering of EPUB and MOBI.
- Automatic discovery of upright printed diagrams from their 8x8 square pattern, with or without a frame, on plain, hatched or coloured boards, then per-square ONNX recognition. A square diagram picture that a book stretches to fill its page is found too.
- Each book teaches Chessleaf its own printing. Print fonts that shade their white pieces make the recognition model call them black; Chessleaf sorts a book's examples of each piece into its two shapes and uses the result only where it leaves the sampled positions more like chess positions. A page read before this is known is read again, and the reader is told when a diagram changed.
- **Correct position** opens the printed diagram with a marker on every square showing what was read. Set pieces, the side to move, and which side is at the bottom; hard-to-read squares are outlined. A diagram that was found but could not be read can be set by hand. Corrections are kept and the movable artwork is rebuilt from them.
- Your own moves on a diagram are saved as you make them, with variations, and are offered again under **Your analysis** whenever you return to the page.
- **Engine analysis** is an optional second opinion on the selected position: White's evaluation, search depth and a short best line. It starts off, remembers your choice on this browser, and downloads the small Stockfish engine only when enabled. Tap its first move to add it to your own analysis. An evaluation bar appears beside enlarged diagrams only. Analysis runs locally in a worker, pauses in hidden tabs, and stops after depth 22 or eight seconds per position.
- Each book remembers its piece artwork. Opening a book for the first time samples pages in the background (usually under a minute) until all twelve pieces and about thirty diagrams have been seen, so promotions and corrections use the book's own printing.
- In-place legal chess moves, captures, explicit promotion choice when matching artwork is available, undo, reset, keyboard controls, and enlargement without losing the position.
- Exact original diagram image before moving and after reset. After a move, reconstructed backgrounds and transparent scanned piece cutouts maintain the book's style.
- **Follow a line** reads pasted notation excerpts in algebraic, figurine, and common English descriptive notation (`P-K4`, `Kt-KB3`, captures, castling, promotion). Verified main lines and parenthesized variations are clickable. Ambiguities stop that branch rather than being guessed.
- **Link passage** lets you select up to eight ordered rectangular regions with a mouse or finger, review the reading beside the selected print with every verified move marked where it is printed, and save its association to the printed diagram. Selecting a move in the reading plays it; stepping through the line highlights it. Saved highlights reopen the linked moves; the docked navigator remains available with an enlarged board.

## Model-first passage reading

Open **Settings** and choose **ChatGPT / Codex** or **OpenAI API key**. Complete device-code sign-in yourself, or enter your own API key. Save your connection choice and model name (default `gpt-6-luna`). Availability depends on the chosen account/provider; a name in settings does not establish entitlement. This adapts AutumnWeb's connection flow, with independent Chessleaf credentials.

Select a diagram, choose **Link passage**, draw around the associated text, and choose **Review passage**. With a connected provider, the original image crops go directly to the model; there is no intermediate OCR pass. Only text you actually type/edit is included as extra context. The returned transcription remains visible and editable before saving.

The server independently checks the graph, exact source-move fragments, distinct printed occurrences, and move legality from the printed position. Every resulting FEN is computed locally; a model cannot supply replacement positions. Rejected moves and descendants are withheld. Ambiguous mainline groups are withheld rather than ordered arbitrarily. These checks do not prove a model transcribed a scan faithfully, so compare the review with the original passage: the reading is shown next to the selected crops, with verified moves, unused fragments and unclear text marked differently. When the page carries the book's own text, the model's moves are compared with it, and any it does not contain are marked **check against the print** (never removed). This comparison happens on your computer and the book's text is not sent to the model. Local OCR is not used as a second opinion: on a scanned test page it took 6 to 36 seconds per crop, about as long as the model, and dropped whole lines.

**Variation starts.** A branch the model attached where it cannot be played is tried at every verified position in the passage. Its whole branch must replay, each quote must still establish its move, and a printed move number (`1...Kd7`, `14.`) must fit the position. If exactly one place fits, the branch is attached there as a *suggested start*, and saving waits until you confirm it; if several fit, you choose; otherwise it stays withheld with the reason. A variation whose printed number disagrees with where it stands is flagged. Any variation can be moved to another position where it plays, or left out. Only starts the review offered can be chosen, and the server re-derives the whole reading each time. The local reader uses printed move numbers too: a bracketed variation that cannot be played where PGN puts it, but plays from the earlier position its number names, is moved there as a suggestion.

**Passages that do not fit the diagram.** When a passage stops at its first moves, Chessleaf looks for one misread square: squares marked as hard to read first, then a piece of the wrong colour, then side to move and which side is at the bottom, then any other single square. A correction is offered only if it makes most of the passage play, and equally good corrections are listed together rather than one being chosen. Nothing changes until you confirm it or save it from **Correct position**; the passage is then checked again from the corrected position using the stored reading, without asking the model again.

If the request fails, the selected connection is unavailable, or you choose **Use local backup**, RapidOCR and the deterministic parser run locally. No alternate paid provider is selected automatically. Local OCR is slower and figurines are often misread; edit the transcription or paste the notation when necessary. The first OCR run initializes packaged local models without downloading models at request time.

Provider credentials are encrypted on the server (Windows DPAPI; a private Fernet key on other systems) and are never returned to the browser. Model/settings routes require a separate paired-browser token. Open Settings from `localhost` on the laptop to get the pairing code; enter it in Settings on your phone. This grants that browser access to the configured model connection. The phone keeps this pairing token in session storage, not the API key or OAuth tokens.

## Current limits

This is the artwork/interaction proof, not a finished universal chess OCR reader. Recognition assumes White at the bottom unless a king is at home the other way round and the pawns agree; set it in **Correct position** otherwise. A book's own printing settles which side a piece belongs to only once enough of its diagrams have been sampled, and only for pieces where the evidence is clear; which piece it is, and whether a square is empty, still rest on the recognition model, which is weakest on coarse scans of hatched boards. Skewed photos, diagrams set in a chess font that the file does not carry, and damaged scans are not handled. Low-confidence readings must be checked against the page.

Whose turn it is is inferred only when check establishes it; otherwise White is a starting assumption. Set **First to move** to match the book; the choice is remembered. Castling rights and en passant are not recovered from static diagrams. Piece cutouts can retain scan artefacts. A piece the book never prints cannot be shown in its style; a move needing it is blocked with an explanation.

Engine analysis uses the smaller, single-threaded Stockfish network to keep phone downloads and battery use modest. It needs a browser with WebAssembly support. Unplayable recognised positions must be corrected first; checkmate and stalemate show the result directly. Static diagrams have no recovered castling or en passant rights, so the engine uses the position as shown. Engine moves need the same book artwork as hand-made moves. The engine is a second opinion, not a check that the printed position or passage was read correctly.

Source association is manual: choose the diagram and select the related passages in reading order. Automatic whole-book association, semantic matching across distant pages, whole-book artwork collection, and cloud/device sync are future work. On pages that carry real text (born-digital PDFs and EPUBs), a highlighted passage is read exactly from that text rather than recognised from the picture; text laid over a scan by someone else's OCR is not trusted. The local parser is conservative and cannot reliably infer prose-based jumps to earlier positions; printed move numbers help only where a variation cannot be played otherwise. EPUB/MOBI use a stable rendered layout in this prototype rather than adjustable reader typography. Protected files are unsupported. Authentication and provider transports have mocked coverage; a real account login/model inference still needs user testing.

## Development and checks

```powershell
.\.venv\Scripts\python -m pip install -r requirements-dev.txt
.\.venv\Scripts\python -m pytest
npm run build
npx playwright test --config playwright.board.config.ts
npx playwright test --config playwright.reader.config.ts
npx playwright test --config playwright.linking.config.ts
npx playwright test --config playwright.pwa.config.ts
```

Reader end-to-end tests use `CHESSLEAF_TEST_BOOK` when available and otherwise skip the private-book checks. They start their own server with a separate data folder, so moves played by tests are never saved into your library. No test book or extracted book artwork is included in source control. The board component tests use synthetic test artwork.

PWA checks require `npm run build` first and run against the real server with a fresh temporary data folder, no book or model. They cover installability, API cache exclusion, offline recovery, lazy engine caching, and changed asset hashes. `CHESSLEAF_PYTHON` selects the server's Python and `CHESSLEAF_PORT_OFFSET` shifts test ports for parallel checkouts. Regenerate the committed icons with `python scripts/generate_icons.py` in the existing Python environment.

For frontend development, start `uvicorn server.app:app --port 8766` in the venv and `npm run dev`; Vite proxies `/api` to the reader backend. Production/local packaged use serves `dist` and the API from one port.

The Vite engine asset plugin serves the pinned `stockfish` npm package's lite single-threaded JS/WASM pair directly from `node_modules` in development and copies it into `dist/engine/stockfish-19.0.1/` during a build. The matching files stay adjacent, with GPL and source notices. Engine binaries are never committed. No CDN, cross-origin isolation, or `SharedArrayBuffer` is needed, including on plain LAN HTTP.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for recognition-model attribution and dependency licensing considerations.
