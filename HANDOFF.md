# Current development checkpoint

Updated 2026-12-06. The current `piece-model` build and its verification are recorded in [the recognition performance checkpoint](#session-checkpoint-2026-12-06-recognition-performance). Opus's board-model section records the original training and evaluation. Earlier checkpoints are historical.

## Product goal

Chessleaf is a chess book reader for desktop and mobile. Play directly on the printed diagrams while keeping the book's pieces, hatching, and page layout. Follow the author's main line and sidelines on that same board, and explore your own moves from any position. Support scanned PDFs, EPUB, and DRM-free MOBI, including algebraic, figurine, and older English descriptive notation.

The first association workflow lets the reader choose a diagram and mark its passage. Longer term, Chessleaf can suggest links using diagram references, page layout, reading order, and legal replay, with manual correction available when the evidence is unclear.

## User decisions

- User selects a printed diagram and highlights one or more associated passages.
- Default with a connected provider: send the selected image crops directly to the selected model, plus actual user-entered text when present. Do not run OCR as an intermediary or feed generated OCR text back into model requests.
- Local OCR + deterministic notation parsing is the backup for unavailable AI/network or explicit local reading.
- Default model is `gpt-6-luna`; model name is editable in Settings.
- Borrow authentication implementation from **AutumnWeb**, with separate Chessleaf credentials. Never inherit Autumn or desktop Codex credentials.
- Model results must become a source-associated, legally validated move tree with sidelines and parentheticals. Legal moves alone do not prove faithful transcription; show the excerpt and reviewable result before saving.
- User authorized subagents and GitHub pushes; requested checkpoint/backup as usage gets low, while continuing work.

## Implemented

- `server/ai_provider.py`: encrypted local configuration (Windows DPAPI; Fernet elsewhere), loopback-issued browser pairing token, protected settings/model routes, API-key and Codex device-code login, refresh, provider selection, direct vision Responses/SSE handling, no hidden paid fallback.
- `server/selection.py`: bounded ordered crop extraction and offline RapidOCR backup. Actual offline OCR tested with all socket connections blocked. RapidOCR 1.2.3 needs PNG bytes, not Pillow objects. Figurines in the private test scan are unreliable; editable review warnings are essential.
- `server/line_tree.py`: independently reconstructs every position from printed initial FEN, validates graph/legality, rejects model-supplied FENs, requires the quoted fragment to parse to the exact proposed move, uses distinct source occurrences, withholds ambiguous mainline groups.
- `server/linked_passages.py`: source/diagram-bound interpretation, image-first provider use, OCR only on fallback, opaque server-side drafts, authoritative save/read routes. Crops and links remain in ignored `.chessleaf`.
- Frontend: Settings + device pairing, mouse/touch rectangle highlights, direct model review, editable transcription, explicit local backup, saved source highlights, branching move navigator usable while the original-art board is enlarged.

## Validation so far

- First prototype: 44 local checks and GitHub CI passed at `b8aedfc`.
- New provider tests: 22 passing with network mocked; no actual login or real model inference was initiated.
- Selection tests: 24 passing; actual local OCR verified on generated text and private ignored crop.
- Frontend linking: 14 mocked desktop/Pixel tests passed, including first action sends raw images without preceding OCR, and no generated transcript is sent as human context.
- Parent validator/router tests: 24 passed after quote-grounding/duplicate-occurrence/mainline safeguards.
- Full new Python suite passed 96 tests after these changes.
- Production frontend build passed after latest model-first frontend changes.
- Actual PDF integration passed on desktop and Pixel emulation. A selected passage survives save/reload, replays from the printed starting position, and supports undo on the enlarged board. The test caught and now covers a parser bug that had returned the final position as the starting position.
- GitHub CI passed for implementation commit `511d6e5`, including the mocked browser linking checks.

## Next work

The four items listed here on 2026-11-11 were worked on 2026-11-15 (see that checkpoint). What is open now:

1. Test on a physical phone or simulator: HTTPS trust, installing the app, notch and home-indicator spacing, the engine on a real phone, Safari. Only Pixel emulation in desktop Chrome has been run.
2. Piece type and empty squares still rest on the tile model alone. Coarse scans of hatched boards read empty squares as pieces (Batsford Openings, 1001 Brilliant Chess Sacrifices) and one small scan reads pawns as knights (the small-format My System). The same per-book glyph sorting could vote on type.
3. Automatic association: segment paragraphs, columns and variation roots, anchor on diagram references, then label a random held-out set before offering suggestions. Numbered puzzle books are the best first target.
4. Try the passage review, variation starts and position repair with a live model on dense pages; they have mocked and local coverage only.

## Session checkpoint, 2026-11-11 (Fable)

Merged into `main` on 2026-11-12 from branch `fable/recognition-editor-textlayer`, after GitHub CI passed on the last code commit.

### What changed

- **Finding diagrams** (`server/recognition.py`). Boards are found from the 8x8 light/dark pattern itself (`pattern_candidates`), so faint frames, coloured squares, hatching and outside coordinates all work. `refine_grid` snaps to the printed square edges, `_settle` steps off two-square misalignments, `grid_quality` scores a grid from square corners. The old outline finder (`board_candidates`) remains as a second source and alternate crop. On 8 sampled pages from each of the 80 books in `C:\Users\mushu\Videos\Chess\Books`: 695 diagrams became 1,216, and books with none went from 28 to 7. Page cache is now `page-N-v3.json`.
- **Per-book memory** (`server/app.py`, `server/store.py`). `sprites.json` keeps the best cutout of each piece from confident readings; `scan_artwork` samples pages in a background thread on open until all twelve are found (2 to 38 pages, 3 to 28 seconds on five real books). `page_view` is the page as the reader should see it: recognised page plus book artwork plus corrections. `GET /api/books` lists earlier books; re-uploading the same file keeps one copy.
- **Corrections** (`server/diagrams.py`, `src/PositionEditor.tsx`). `PUT /api/books/{id}/diagrams/{diagramId}` stores squares as printed (`rows`, top row first), orientation and side to move in `corrections.json`, checks the position is playable, and re-runs `recover_art` with the corrected squares. `linked_passages` receives `page_view`, so passages start from the corrected position. Boards that were found but not read are returned with `unread: true` and can be set by hand. Squares under 0.7 confidence come back as `uncertain` and are outlined in the editor.
- **Reader analysis** (`src/analysis.ts`, `src/main.tsx`, `src/Board.tsx`). `Board` reports hand-made moves with the full line and the position it began from (`onUserMove`). The reader keeps one tree per diagram and side to move, and sends the whole tree on every change to `PUT /api/books/{id}/analysis/{diagramId}`, where it is replayed for legality and stored in `analysis.json`. Analysis of a position that is later corrected is kept on disk but no longer offered.
- **Side to move** now belongs to the diagram ("First to move") and is saved. A passage starts from the printed diagram with that side to move, no longer with whoever is to move after exploring. One mocked test was changed to match.
- **Text layer** (`server/textlayer.py`). `read_layer` stores word positions in `page-N-text.json` and classifies the page: `book` (real text), `ocr` (invisible text, a full-page image, OCR font names, or OCR-style figurine debris), `none`. A highlighted passage on a `book` page is read from those words. If it is strictly plain notation it is resolved locally even with a model connected; otherwise the model gets the image crops only, as before. ChessBase figurines `U+E024`..`U+E028` map to K Q R B N.
- **Notation reader**: printed assessments (`+-`, `=`, `±` ...) and `1…` move numbers are passed over; prose is skipped only when that reads further than stopping at it.
- **Settings**: a provider chosen while saved settings were still loading used to be overwritten by them; the form now keeps the choice (this surfaced as a CI-only failure).
- **Tests**: 113 Python tests, 10 board and 22 mocked linking browser tests pass. `playwright.reader.config.ts` now uses its own port (8770) and data folder so it can never write test moves into the real library.

### Live model test (done, with the user's sign-in)

Provider `codex`, model `gpt-6-luna`, Dvoretsky PDF page index 18, two reads, both from image crops only.
- "1 Rf4?? Kg5!" under diagram 1-6: 9 seconds, both moves verified.
- The Moravec passage under diagram 1-4 (about ten printed lines with sidelines): 37 seconds. Main line of thirteen moves and two sidelines verified. One sub-line ("1...Kd7 2 Kg3 Ke6 3 Kh4") was attached to the wrong parent by the model and withheld by the validator, as designed. The transcript used white and black figurines correctly.

### Known gaps

- The tile classifier (fenshot, trained on screenshots) misreads some print fonts. Worst seen: Gambit-style books (Nunn), where a shaded white queen is read as black. Flattening the hatching and ink-density colour checks were both tried and removed; neither separates those glyphs. Best next idea: glyph voting, where identical piece shapes across a book must share one label. The editor is the remedy meanwhile.
- No diagrams found in Tactics Time (Brennan & Carson; boards stretched non-square to fill the page) or Invisible Chess Moves (diagrams are a chess font that MuPDF renders as letters). Five other books had no diagrams on sampled pages.
- Five books lost one diagram each on sampled pages versus the old detector (Marin Pirc, Complete Endgame Course, Taming Wild Chess Openings, Silman Endgame Course, Ultimate Puzzle Book). Not investigated.
- `facing` (Black at the bottom) is deliberately timid; most flipped diagrams need the editor.
- Quality Chess text layers encode figurines as Latin-1 symbols and their EPUB is OCR debris; both fall through to the model or OCR. A per-font map would make them exact.
- Saved passages are flagged when their starting position changes. Reread and save to update the existing link. Legacy IDs that referred to different locations in v2 and v3 need manual relinking.
- Not yet tried on a physical phone. The editor and analysis row were checked at desktop and Pixel emulation only.

Survey and probe scripts lived in the session scratchpad, not the repo. The method: sample pages, run `detect_boards`, write annotated pages and crop-versus-reading tiles, review by eye.

## Saved-work fixes, 2026-11-13

- Diagram IDs follow uniquely matching page rectangles across recognition versions and changes from unread to readable. The v4 cache seeds its ID registry from the existing v3 cache or v2 where needed. Retired IDs stay reserved.
- Analysis removal follows the path of moves on the board, so transpositions retain separate branches. Analysis saves are queued in browser storage until the server acknowledges them. Failed saves can be retried from the reader.
- Saved passages are checked against the current diagram before replay. Stale drafts are rejected on save, and a reread can replace the saved link in place.

## Session checkpoint, 2026-11-15 (Fable, with Sol 6.1 and Opus 5.5 subagents)

Branch `fable/next-work`, pushed, not merged into `main`. Five streams, four of them delegated and merged.

### Piece reading (Fable)

- **Colour from each book's own print** (`server/glyphs.py`). For each piece type and square shade, a book's tiles are aligned, sorted into two shapes (seeded by how light the glyph's interior is, refined by nearest average), and the split is kept only if it makes at least two sampled positions more plausible and almost none less (`oddness`: kings, piece counts, same-shade bishops). Ink density alone and unvalidated clustering both fail; the chess check is what makes it safe. Only colour is decided; type and empty squares stay with the tile model.
- **Measured** on 16 sampled pages from each of the 78 PDFs: 21 books get corrections, 665 squares change, impossible-count total 914 to 410 (Ultimate Chess Puzzle Book 212 to 10, Logical Chess 63 to 1, Nunn's Understanding Chess Middlegames 36 to 2). Changed tiles were reviewed by eye in montages; all seen were white pieces that had been read as black. Books the tile model already reads well learn nothing and are untouched.
- **Flow** (`server/app.py`). `scan_artwork` samples until twelve cutouts and `GLYPH_BOARDS` (32) diagrams are seen or 80 pages are read, learns, writes `glyphs.npz` and `glyphs.json` (`generation` 0 means nothing to apply). With a model, the cutout pool is reset and sampled pages are read again. `process_page` keeps `page-N-v4.json` but records `glyphs`; a page cached under another generation is read again and its art files get a `-v4gN` prefix. The reader polls `/artwork` until sampling ends and replaces diagrams whose position changed. Sampling took 20 and 33 seconds on two image-heavy books and 82 seconds on Tactics Time. If the server stops before sampling ends, it starts over next time.
- **Sharper tiles.** Many scans are 300 to 600 dpi while pages render at about 144 dpi. Each diagram is re-rendered alone at up to four times the page render for the glyph tiles (`detail` in `process_page`). The tile model still reads from the page render, and cutouts are still cut from it.
- **Stretched diagrams.** A picture placed in a box of another shape than its pixels gives a height scaling to undo before looking for squares (`stretched_boards`). This finds Tactics Time, which stores 450x450 diagrams in 242x320 point boxes.
- **Orientation** (`facing`). A king at home the other way round, backed by pawn evidence of five or more, turns the board. In the sample this turned 12 more genuine diagrams (Alekhine, Bill Harvey, Visualwize) and none in the endgame books.
- **False diagrams.** A rectangle with two flat ranks or files (the foot of one diagram, the caption, the head of the next) is rejected in `grid_quality`; 30 such rectangles went from the sampled pages of 1001 Brilliant Chess Sacrifices alone. One flat line is allowed, because real boards with a loose edge have one.
- **A Windows race fixed.** `book.json` was read outside the store's lock while opening the book replaced it; the longer sampling made "Access is denied" likely. All access now goes through `server/store.py`, which also retries a refused replace.

### Engine (Sol 6.1)

`stockfish@19.0.1`, build `stockfish-19-lite-single` (about 1.9 MB, single-threaded, no `SharedArrayBuffer`, so it works over plain LAN http). `build/engineAssets.ts` serves it from `node_modules` in development and copies it to `dist/engine/stockfish-19.0.1/` on build; no binaries are tracked. Off by default, remembered in `localStorage`, nothing downloaded until switched on. The study bar shows the evaluation from White's side, depth and a six-ply line; the first move can be played and lands in the saved analysis; a thin bar sits beside the enlarged board only. Searches stop at depth 22 or about 8 seconds, pause when the tab is hidden, and never start on an unplayable position. Code: `src/engine.ts`, `src/useEngine.ts`, `src/EnginePanel.tsx`, `tests/engine.test.ts`.

### Installable app and HTTPS (Sol 6.1)

`public/manifest.webmanifest`, icons generated from `leaf.svg`, `public/sw.js` (hand-written: shell assets cache-first, navigations network-first with the shell promoted only after its assets are cached, `/api/` never cached, engine files cached after first use), `src/pwa.ts`, `src/PwaControls.tsx`. `.\run.ps1 -Lan -Https` serves TLS from a local certificate authority kept in `<data>/tls/` (`server/tls.py`); the server certificate is renewed when the machine's names or private addresses change; only the public CA certificate is downloadable (`/api/tls/ca.crt`). README has the Android and iOS trust steps. `server/static.py` now holds one static-files class for both the no-cache entry points and the WASM type. The pairing token is still in session storage, so an installed app must be paired again after it is closed; making it durable is a security decision left to the owner.

### Passage review, variation starts, position repair (Opus 5.5)

The agent ran out of usage after committing; its eight commits were merged and verified by the full test run, and it reported once its limit reset, with nothing further to merge. Three choices it made are the owner's to confirm: saving is refused until a suggested variation start is confirmed (the alternative is saving with the flag kept); saved passages now keep the model's raw reading in `lines.json` so they can be revised later (it is stripped from what the browser receives); and a long reading spends at most two seconds looking for alternative starts for variations that already play. `server/passage_review.py`: every variation start with the other places it could start, a withheld branch tried at every verified position (unique fit attached as a suggestion that must be confirmed before saving), printed move numbers checked, model moves compared with the book's own text layer where one exists (`printCheck`). `server/position_repair.py`: when a passage stops at its first moves, one changed square, side to move or orientation is suggested if it makes most of the passage play; ties are listed; nothing is saved without the reader. `POST /lines/revise` re-derives a reading from the stored source without a model call. Frontend: `src/TranscriptReview.tsx`, `src/BranchReview.tsx`, `src/RepairSuggestion.tsx`. Local OCR as a second opinion was measured and left out (6 to 36 seconds per crop and dropped lines). Not yet tried with a live model.

### Automatic association study (Sol 6.1)

No model calls. Prototype `server/association.py` (pure functions, no routes), tests, and `tools/association_study.py` with instructions; the full report and labels are outside the repo under the system temp folder `chessleaf-association-20261115`.

- Text layers by file (up to twelve pages each): 35 of 80 predominantly real text, 25 OCR, 19 none, 1 mixed. So about 44% of the library is eligible for association without a model, as a ceiling.
- 61 diagrams across ten books checked by eye, deliberately enriched for hard cases and not held out: the top candidate was right for 30, wrong for 30, one unresolved. Length of legal replay did not pick the right fragment within a game's own analysis (later variations often replay from the diagram too).
- Legal replay does reject unrelated diagrams: from the 30 correct passages, 0 of 380 wrong-diagram pairs replayed four plies. In the broader unverified pool, six-ply false matches still occurred (18 of 1,782), mostly similar opening positions.
- Reliable signals in the sample: text starting immediately under the diagram (4 of 4) and a matching diagram or puzzle number (7 of 7). Numbered puzzle books did best (Desert Island Puzzle Omnibus 6 of 6).
- Recommendation: never link silently. A conservative gate (score 70 or more, six plies, margin 12, immediate run or matching reference, no review flag) offered 1 of 209 diagrams. Scanned books would need about one model request per page (median 271 pages a book), which is a cost decision for the owner.
- It also found that the notation parser accepts a printed capture onto an empty square; the prototype checks this separately, the parser itself was not changed.

### Checks on the merged branch

179 Python tests; production build; browser suites: board and engine 21, linking 36 (desktop and Pixel), PWA 10, reader 8 and live linking 2 with the private Dvoretsky PDF in isolated data folders. GitHub CI passes on `ec6bb57`: pytest, build, board and engine, linking, and the PWA suite (which needed `CHESSLEAF_PYTHON: python` in `checks.yml`, since the runner has no `.venv`). One old linking test checked for the side-to-move save without waiting for it and failed once in CI; it now waits. On a cold dev server the first browser test can time out locally; a second run passes.

### Not done

- **Phone simulator.** The EAS Simulator refused to open: no EAS project is chosen for that host in T3 Code's Settings, and Chessleaf is not an Expo project. Phone-size checks are Pixel emulation only. The header was fixed for phone widths during those checks (three buttons no longer push "Open a book" off the edge).
- **Invisible Chess Moves.** Its diagrams are text in a chess font the file does not carry, so every viewer shows letters. The letters do encode the position (upper and lower case for the square shade), so it could be decoded from the text layer; not attempted.
- The five books that each lost one diagram against the old detector, and Quality Chess figurines in text layers, were not looked at.
- Engine: multi-threading (needs HTTPS plus isolation headers) and endgame tablebases were left out on purpose.

## Session checkpoint, 2026-11-16 (Opus 5.5)

Work now goes straight to `main` (owner's choice on 2026-11-16); `fable/next-work` was fast-forwarded into it. `render.yaml` and `docs/hosting.md` now name `main`, but the Render service keeps deploying whatever branch its dashboard tracks until the owner switches it, so the remote `fable/next-work` branch was left in place.

### Faster page turns

The reader used to blank the page and wait for the whole page to be recognised (about 1 second a page on the desktop, far longer on the free hosted service, where the background artwork scan also held the only render slot), and the arrows were disabled meanwhile.

- `GET /api/books/{id}/pages/{n}/image` draws the printed page alone (`page_image`, about 0.2 seconds) without waiting for recognition. `process_page` reuses that picture, and both write it in one step under a per-page image lock. `page_view` now returns this address as `imageUrl`, so the reader downloads each page picture once.
- Page and picture requests are marked with `reading()`; `scan_artwork` calls `yield_to_reader()` before each page, so background sampling waits while pages are being turned (at most 30 seconds per page, so it still finishes).
- Reader (`src/main.tsx`): the picture shows at once with a "Reading the diagrams" line, and the diagrams appear when recognised. The arrows stay enabled. A quarter of a second after a page settles, the previous and next pages are fetched with their pictures and diagram art, and kept for a minute; a turn onto one shows in about 35 ms.
- Measured on cold pages of the Dvoretsky PDF: picture 170 to 200 ms, all diagrams about 0.6 to 1 second later. Before this change, nothing showed for about 0.9 seconds.
- Dead code removed: `pathTo` (`src/analysis.ts`), `proposal_of` (`server/passage_review.py`).
- Checks: 196 Python tests; build; browser suites linking 38, reader 8, PWA 10, board and engine 21.

## Session checkpoint, 2026-12-04 (Opus 5.5)

### White pieces showing the hatching through (glyph colour)

Reported on the hosted app: Silman, *How to Reassess Your Chess*, printed page 6 (PDF index 19), Diagram 5 read the white queen on d2 as black and announced check. In that font a white piece on a hatched square is only an outline, with the hatching showing through its body. The glyph learner seeds its two-glyph split from how much of a piece's interior is paper, so those white queens were barely lighter than the black ones (split score 2.8 against a threshold of 3) and the group was never learned, although the refined pixel-by-pixel split separated all 31 queens cleanly (11 white; the tile model had called only 5 white).

- `server/glyphs.py`: a weak lightness split (score 2 or more) is now refined like a clear one, but kept only if the final split leaves a margin between the groups of at least a quarter of their distance. Splits that passed before are unchanged. The chess check still decides whether a group is learned.
- `glyphs.VERSION` (now 2) is stored as `learner` in `glyphs.json`; a book taught by an earlier learner samples and learns again on its next opening, so already-opened books (the user's hosted Silman) get the fix. `last` keeps the highest generation so a relearn that finds nothing (generation 0) cannot later reuse a number a stale cached page carries.
- Measured on the same 32 sampled boards from each of the 78 PDFs, old against new learner: six books learn more, none worse; impossible-count total 465 to 386 (Silman 21 to 2, Mastering the Chess Openings 3 17 to 2, Chess Middlegames: Essential Knowledge 13 to 2, Batsford Openings 84 to 60, Averbakh 20 to 14, Alburt 8 to 4). Every newly changed square in those six books was checked by eye in montages: all were white pieces read as black (outlined rooks and queens, shaded Gambit-style queens, Batsford's outlined bishops, Averbakh's kings). Two Batsford "bishops" are empty hatched squares, the known type error.
- Silman page 6 Diagram 5 now reads `r2qbrk1/pppnbnp1/3p1p1p/P2PpP2/1PP1P1PP/1N1BBN2/1K1Q2R1/2R5`, no check.
- Tests: synthetic see-through queen (fails on the old learner, passes on the new; the new one passed all ten seeds tried), and a relearn on an old `glyphs.json`. 198 Python tests pass.

## Session checkpoint, 2026-12-04 (Opus 5.5): local-first apps

The user decided (see `docs/local-first-plan.md`) to replace the hosted web app and Python server with two installs, Windows and Android, from one React UI in Tauri 2. They are the only user; nothing is migrated. Cloud sync waits; the devices meet on home Wi-Fi.

### Engine in TypeScript (step 1, done)

- `src/engine/` ports `recognition.py`, `glyphs.py`, `textlayer.py` and page rendering to TypeScript on WebAssembly: `mupdf` (MuPDF 1.28.6, the same as PyMuPDF), `@techstark/opencv-js`, `onnxruntime-web/wasm` (single thread). It runs in a Web Worker (`worker.ts`, messages in `protocol.ts`).
- Compared square by square against Python on the whole test library (80 books, up to 80 pages each, `tools/engine_reference.py`, `tools/engine-compare.ts`, `tools/engine-report.ts`): **all 78 PDFs give identical final boards** (every FEN, every square), identical renders and tile readings, confidence gap at most 0.00001. Time per page in Node about 1.5x Python.
- EPUB: mupdf.js's `isReflowable()` drops its answer, so EPUBs were never laid out; `openBook` now lays out every non-PDF format. Page breaks still differ slightly from PyMuPDF (Aagaard 821 vs 823 pages), so pages are not comparable one to one; reading quality is the same (Aagaard: 188 vs 189 boards, 123 vs 138 flagged for review). Both apps share the WASM build, so diagram ids agree across devices.
- Artwork (piece pictures, backgrounds) is not bit-identical: WASM OpenCV's cubic resize differs by 1 on a few percent of values, and a near-tie sometimes picks a different, equally good hatched square to fill under a lifted piece.
- No MOBI is in the test library; MOBI goes through the same MuPDF path, untested.

### Apps (steps 2 and 3)

- `src/local/`: the reader's `/api/*` requests are answered on the device by a `fetch` shim (`router.ts`) over `LocalLibrary` (`library.ts`, a port of app.py/diagrams.py, same file layout under `books/<id>/`). Stores: `TauriStore` (AppData), `OpfsStore` (browser dev), `MemoryStore` (tests).
- `src-tauri/`: Tauri 2 shell, identifier `app.chessleaf.reader`. `npm run app:build` (Windows), `npm run app:android` (APK; needs `ANDROID_HOME`, `NDK_HOME` = `%LOCALAPPDATA%\Android\Sdk\ndk\27.1.12297006`, `JAVA_HOME` = PyCharm's `jbr`, Rust from `%USERPROFILE%\.cargo\bin`). `src-tauri/gen/android` is generated by `tauri android init` and kept in git; the release build allows cleartext HTTP for LAN sync.
- Windows debug app verified: import, recognition, moves, analysis saved, corrections with art, restore.
- Android emulator (API 36, x86_64) in airplane mode: import through the system picker, page 12 of Colle gives the same 3 FENs as Python. Uncached page: text 0.7–0.9 s, one diagram about 1.5 s, two about 2.3 s; cached about 40 ms. The emulator runs on the PC's CPU: **time it on a real phone** before trusting these.
- Test tips: Git Bash rewrites `/api/...` and `/sdcard/...` arguments; set `MSYS_NO_PATHCONV=1`. Drive the Windows app with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and Playwright `connectOverCDP`; the Android debug WebView through `adb forward tcp:9334 localabstract:webview_devtools_remote_<pid>` and raw CDP (Playwright cannot attach to it), see `tmp/android-time.mjs` (not committed).

### Sync (step 4)

- `src/local/sync.ts`: what the reader made (book records, progress, corrections, analysis, saved passages) is split into records keyed `book/<id>`, `progress/<id>`, `correction/<id>/<diagram>`, `analysis/<id>/<diagram>`, `line/<id>/<link>`. Each device stamps a record when it sees it change (the record's own `updated`/`opened`/`createdAt` time where it has one), later stamp wins, deletions travel as tombstones, state in `sync/state.json`. Book files and correction pictures follow as files; a book must hash to its id. Page readings, glyphs and artwork are rebuilt where needed.
- `src-tauri/src/sync.rs`: the computer listens on port 47813 (any free port if taken) while phone sync is on; bearer pairing code; files stream from and to AppData in Rust with the hash check; manifest/records/apply are handed to the app's JS over a Tauri event and answered with `sync_reply`.
- `src/local/syncService.ts` + `src/LibrarySync.tsx` (Settings): the computer shows address and a 12-letter code; the phone pairs once, syncs on opening and with "Sync now". Device settings live in `private/sync.json` and never sync.
- QR pairing (`src/SyncQr.tsx`): the computer also shows `chessleaf://pair?address=…&code=…` as a QR code (`qrcode`, drawn as SVG); on the phone "Scan the code" opens the back camera (`getUserMedia`), reads frames with `jsqr` a few times a second, and pairs with what it finds. Typing the address and code still works. Android asks for the camera on first scan: `CAMERA` is in the app manifest and Tauri's WebView client requests it when the page does. Android 17 also blocks apps targeting SDK 37 from the local network (the phone's shell could reach the computer, the app timed out): the manifest declares `ACCESS_LOCAL_NETWORK` ("Nearby devices"), `MainActivity.kt` exposes `window.chessleafAndroid` (`localNetwork()`, `askLocalNetwork()`), and `SyncService` asks through it before pairing or syncing.
- Tests: `npx tsx --test tests/unit/sync.test.ts` (merge, tombstones, last change wins, damaged files, pairing over a fake network).

### Page size

The page used to stay 800px wide whatever the window. It now fits the whole page in the window's height (never narrower than 360px, never wider than the column; `--page-aspect` is set on `.book-page` from the page's shape, `--page-chrome` on `main` is the height above it). "Fit width" beside the page numbers fills the column instead, which grows to 72% of a wide window; the choice is kept in `localStorage` (`chessleaf:pageFit`). Phones always fill the width and hide the switch.

### Passages and AI (step 5, first part)

- `src/local/passages/` ports passage reading, line trees, notation, passage review, position repair and the AI provider from Python (delegated; 31 unit tests). Local OCR was left out.
- AI requests go through Tauri's HTTP plugin (`src/local/tauriPlatform.ts`), allowed only to the OpenAI hosts in `src-tauri/capabilities/default.json`, with redirects off. Keys and sign-ins are stored by `src-tauri/src/secrets.rs`: DPAPI-sealed for the Windows user, app-private on Android, `AppData/private/<name>.secret`, never in the library or sync. Verified sealed on disk; no live model call was made.

### Broken piece pictures, fixed 2026-12-04

Reported on Colle: after a move, white pieces showed as outline scraps. Python cut them out the same way, so the fault was in the method. On Colle's cream-and-orange board a white piece's body is close to the light square's colour, so only its thin outline differed by more than the fixed grey threshold; where the outline had a gap, the fill kept only a closed part (a bishop's base, a pawn's crescent), and the lightest-square example was always preferred.

- `cutPiece` (`src/engine/recognition.ts`): ink is the largest per-channel difference from the matched empty square, above twice that square's own edge noise (32 to 70); gaps are closed with the original 3x3 square before filling. A clearly broken result (below 0.45) is filled again after sealing its outline along the ignored edge band (a piece whose base reaches the band, like Tactics Training's pawns, is otherwise always open at the bottom), first with the 3x3 square and then a wider ellipse (8%, 12%, 16% of the square), kept only if it comes out whole; used on every piece, wider closing filled between queens' crown points and joined hatching. Measuring ink by brightness instead loses Colle's thin outlines again; the colour measure leaves a slight fringe on a dark piece cut from a saturated square (Smirnov, Hellsten).
- Each cutout gets a score: its filled area against the convex hull of everything that looked like the piece, including outline strokes that could not be filled. At 0.6 or more (`WHOLE_CUTOUT`, `src/engine/protocol.ts`) it is whole and scores 0.6 to 1 by how light its square is, so a plain square still beats hatching that a cutout can carry along; below that it keeps its raw score.
- `src/local/library.ts`: a diagram keeps its own cutout of a piece only if it is whole and cut from a plain square (score 0.9 or more), otherwise takes the best from its page or the book's set (`chooseSprites`): cut from a hatched square, the matched empty square rarely lines up with the hatching, and a solid-looking blob of stripes can pass as whole. Corrections store scores too. `ART_VERSION` 7 renames page caches and art (`page-N-v7.json`, `-v7` assets, older ones removed when a page is read again) and resets `sprites.json` (now carrying `art: 7`; 5 and 6 were intermediate builds only run here), so books already opened relearn their pieces.
- `tools/sprite-audit.ts` checks every book: white and black of a kind should cover about the same share of their square, for the book's set, each diagram's own cutouts, and the pieces each diagram would show. Before and after on all 80 books (up to 40 pages each, results under `tmp/sprite-audit/`, not committed): books whose learned set has a broken piece 12 to 0; diagrams with mismatched pieces 402 to 72 of 2,337 (as shown, after the library's choice); none newly broken. Most of the 72 are in My System (25), whose diagrams are all flagged for review so the book learns no set to fall back on, and Averbakh (12).
- A per-book median of aligned examples ("stacking") was tried and measured: it removes stray hatching from some pieces (Korchnoi) but left the count at 72, so it was not built into the app. Outline gaps that repeat in every example came from the edge band, fixed by the seal above. Every piece whose picture changed was compared by eye in before/after montages.
- The app also hung on start whenever the first engine request came before the worker finished loading MuPDF: a message sent before the worker's handler is set is lost. The worker now announces itself and `src/engine/client.ts` waits for it. The version bump exposed this, since every page then needed reading at once.
- Verified in the Windows app on Colle page 5: both diagrams show whole pieces after moves (the test analysis was removed again). Android debug APK builds.

## Next work (local-first)

1. **Remaining piece pictures.** My System (Nimzowitsch, `nimzowitsch_-_my_system.pdf`) has every diagram flagged for review, so it learns no piece set and shows each diagram's own cutouts; better reading there would fix it. Averbakh keeps some hatched-square cutouts; Korchnoi's white king carries a little hatching; a dark piece cut from an orange square has a slight fringe (Smirnov, Hellsten). If a long tail matters, train a small segmentation model: about 100k to 500k parameters on 64-pixel squares, run with onnxruntime-web, piece type as an extra input; train on synthetic boards (free piece sets drawn on plain and hatched squares, with blur, downscaling, halftone and scanner noise) and validate on a small hand-labelled set from real books.
2. Time the Android app on a real phone; test MOBI; keep both sides of a conflicting correction; per-book "Download from device"; local OCR.

## Historical local development (Python server)

Checkout: `C:\Users\mushu\Documents\Programming\TS\chessleaf`

Private test PDF: `C:\Users\mushu\Desktop\Dvoretskys-Endgame-manual-2nd-edition.pdf`. Never commit it or its images. Printed page15 is PDF index18. The user has also browsed later pages; preserve their browser progress.

Start: `.\run.ps1 -Lan`; local launcher config in ignored `.chessleaf/launcher.json` remembers the private PDF.

Run `.\.venv\Scripts\python -m pytest -q` and `npm run build`. Browser configs cover the board and engine, reader, mocked linking, and the installed-app shell (`playwright.pwa.config.ts`). Set `CHESSLEAF_PORT_OFFSET` to shift every config's port and `CHESSLEAF_PYTHON` to use a Python outside this checkout, for example from a second worktree. `playwright.live.config.ts` runs the actual PDF integration in an isolated local data directory when `CHESSLEAF_TEST_BOOK` is set.

Dependencies changed: `opencv-python` replaces `opencv-python-headless` to match RapidOCR requirements. Both should not be installed simultaneously. Runtime now also needs `httpx`, `cryptography`, and `rapidocr_onnxruntime`.

Session pairing token and provider credentials are private, never log or commit them. All auth tests use synthetic credentials. Existing source repo is private: https://github.com/Fingolfin7/chessleaf .

## Session checkpoint, 2026-12-04: app-only build

- Removed the Python server and tests, its comparison and association utilities, deployment configuration and launchers, and the hosted account, device-session and PWA/offline download code. The React Native prototype stays in `android-app/`.
- The React reader always starts its on-device library. AI settings use local routes directly and keep the Tauri-backed credential storage. Wi-Fi library sync still uses its own device pairing code.
- The book engine waits for its worker to finish initialization before sending an import or page request. This prevents a cold-start import from waiting indefinitely.
- After `npm ci`, use `npm run app` for Windows development, `npm run app:build` for the Windows installer, or `npm run app:android` for the APK. Both installers use `npm run build` and `dist/`. `npm run dev` uses OPFS in a browser for development and Playwright. See the README for Android environment variables and verification commands.

## Session checkpoint, 2026-12-04: reader layout and enlarge (Opus 5.5)

The owner asked for a design/UX pass: controls beside the page (dockable left, right or bottom), and an Enlarge that does not hide the text. Layout is described in `DESIGN.md`.

- **Study panel** (`src/StudyPanel.tsx`): `useDock()` keeps the dock (`chessleaf:dock`, default right) and width (`chessleaf:panelWidth`, drag or arrow-key the edge, double-click resets) per device. "Wide" is `(min-width: 900px), (min-width: 640px) and (orientation: landscape)`; anything narrower gets a bottom sheet. The side panel is `position: fixed` and sets `--panel-w` on `<html>`; a bottom panel or sheet publishes its measured height as `--dock-h`, which `main` uses as bottom padding. Only the floating panel writes these variables.
- **Enlarge = pin.** The page's own `.diagram` element is moved with `position: fixed` onto the panel's `.board-slot` (`usePinnedRect` follows it on resize and scroll), so the `Board` is never remounted and keeps its moves. A dashed placeholder stays on the page. `.book-page` no longer sets `isolation`, so the pinned board (z 25) sits above the panel (z 20) and below the header (z 40). The old full-screen backdrop and body scroll lock are gone.
- **Bottom and sheet layouts** keep the page overview (diagram list, linked passages, recognition notes) in the page's flow and float a separate panel for the chosen diagram. Moving the overview out of the flow on selection shortened the page, the scroll position snapped, and the tap landed on the wrong square. That was seen on Pixel emulation and fixed this way.
- **Header** (`PageNavigation.tsx`, `Icon.tsx`): one sticky row on wide windows with the title, page navigation and icon buttons (labels from 1280px). On phones it scrolls away in two rows. `PageTurn` adds Previous/Next under every page. ← and → turn pages unless focus is in a field, a board, a dialog or the resize handle.
- `EnginePanel` no longer measures the old study bar. Passage, line and engine tools live in the panel body; `.panel-body` is a size container named `panel`, so the passage comparison stacks when the panel is narrow.
- **Worker fix** (`src/engine/worker.ts`): the transfer list is deduplicated. Two pictures sharing one buffer made `postMessage` throw ("ArrayBuffer at index N is a duplicate") and failed that engine request. Seen in the browser console while paging through Dvoretsky.
- Checks: `tsc`, `npm run build`, 40 unit tests. The board and engine browser suite passes, but the first test in a cold browser sometimes needs a retry (Stockfish or page load). The reader suite's OPFS and settings tests pass. The real-PDF test times out on its 5-second wait for "Choose a book", on unchanged `main` too: a cold dev-mode start took about 1.4 minutes here. With a warm-up and longer waits it passes on desktop and Pixel, including Enlarge, Return to page and Follow a line. Screenshots from this review are in `tmp/ui-review/` (ignored).
- Not done: dark mode (the dialogs and passage CSS still use literal colours; the new tokens on `:root` are the starting point), a swipe-to-dismiss sheet, and a check on the physical Pixel.

### Later the same session: dark mode, sheet swipe, builds

- **Dark mode** (`src/theme.ts`, tokens at the top of `src/style.css`): every stylesheet now takes its colours from tokens (`--surface`, `--surface-2`, `--warn-*`, `--danger-*`, `--info-*`, `--accent` for filled buttons). The dark set applies under `prefers-color-scheme: dark` unless `data-theme="light"`, and always under `data-theme="dark"`. Settings has an **Appearance** choice: Like this device, Light or Dark (`chessleaf:theme`, per device). The book page, the "Playing in the panel" placeholder, the editor's piece palette and the promotion buttons keep literal light colours, because they show printed ink. `board.css` tokens have fallbacks for the board test harness.
- **Phone sheet**: dragging the grip up shows more of the sheet; dragging down shows less, or closes the diagram when the sheet is already small. A tap still toggles. A pinned board follows the drag (`chessleaf:panel-moved` event, measured in `usePinnedRect`).
- **Builds verified 2026-12-04**: `npm run app:build` gives `src-tauri/target/release/bundle/nsis/Chessleaf_0.1.0_x64-setup.exe`. The release exe was launched against the real library and the new layout drew correctly. Android: `npx tauri android build --apk --target aarch64`, then zipalign and apksigner, gives `dist-app/Chessleaf-0.1.0-arm64.apk`, signed with the debug key. apksigner needs `JAVA_HOME` and the jbr `bin` on `PATH`. It was not installed on the phone; that waits for the owner.
- **Pinned board follows a dock change** (c7542b3): switching between left and right keeps the board space the same size, so no ResizeObserver fired and the board stayed where the panel had been (the owner saw it on the right with the panel on the left). `StudyPanel` now dispatches `chessleaf:panel-moved` whenever `layout` changes. Checked with `tmp/ui-review/dockmove.mjs` (board vs slot offset 0 after each dock; 1061px before the fix). Both builds were rebuilt with it; `tauri android build` also needs `JAVA_HOME` set to the jbr.

## Board model (branch `piece-model`, 2026-12-05/06, Opus 5.5)

The owner asked for a learned piece extraction and recognition model, tested against the hand-built engine, aiming at "virtually any art style or book" with zero misread pieces or failed loads. On this branch the model **replaces** the old reader outright (no toggle): it is being evaluated as a full replacement for main's engine.

### Implementation at the Opus checkpoint

- `src/engine/boardModel.ts` loads `models/piecenet.onnx` (onnxruntime-web, wasm, one thread). One look takes a 512 x 512 RGB picture of a framed board and returns the 64 squares' class probabilities, where the true grid lies in the picture, and a piece-silhouette mask.
- `readBoard` starts from the board finder's frame (`findBoards`, unchanged), moves the frame to where the model sees the grid (when off by at least 0.12 of a square, then refinements of 0.04 or more, at most 3 rounds), and reads the squares. `RenderedPage.square(rect, side)` draws any page rectangle (it may reach past the page) at full source resolution.
- `readPage` reads every candidate. Frames that overlap after correction keep only the surer reading (printed diagrams never overlap; this removes duplicate finds and frames straddling two boards).
- Cut-outs: `boardArt` takes alpha from the model's mask instead of `cutPiece`; the clean background still comes from `alignedTemplate`. The per-book glyph learner is gone from the app path (`learn` returns nothing), and `ART_VERSION` is 8 so cached pages are read again.
- `finishBoards` is unchanged except that a diagram read confidently but printed without both kings (pawn structures, piece exercises, empty boards) is marked `kingless`. It is still shown with its original art and cannot be played as printed; the warning says so instead of "could not be read".
- The old tile reader stays as `readPageWithTiles` for the comparison tools only.
- `vite.config.ts` ignores `tmp/` and `models/`: the dev server stalled watching hundreds of thousands of training files.

The full-precision model file is not committed (about 142 MB; `models/` is ignored except the compact model). Rebuild it as below, or copy it from the owner's machine.

### Model and training (tools/piece-model, Python venv in `tmp/train-venv`: torch 2.11 cu128, timm, opencv, onnx, onnxruntime, pillow, fonttools)

- `model.py`: PieceNet. timm resnet34d encoder, a 4-layer transformer over per-square tokens (13 classes `1KQRBNPkqrbnp`, image order), a U-Net silhouette head at half resolution, and a grid head (stride-16 features pooled to 32 x 32, an MLP to the true grid's x0, y0, x1, y1).
- Synthetic boards (`assets.py` builds the piece pack from diagram fonts and Lichess sets in `tmp/piece-data/assets`; `synth.py` draws boards; `gen_cache.py` pre-renders them to `tmp/piece-data/synth`): 63 piece sets on plain, tinted, hatched, dotted and textured squares, printed badly (resampling, blur, binarising, halftone, JPEG, noise). They also carry marks that are not pieces (numbers and letters, dots, rings, crosses, stars, triangles, arrows, highlights, inner coordinates, smudges), and sets reshaped per board (aspect, shear, stroke). Boards from 100000 on have the marks; from 160000 on also stars and triangles.
- Real boards: `harvest.ts` reads every book with the old engine and saves each found board (`tmp/piece-data/real/<book>/`). Hand labels are in `tmp/piece-data/labels/<book>.json` (264 held-out boards from 22 books plus training-book labels), made with `review.py` sheets, `disagree.py` (model against engine, settled by eye) and `fixlabel.py`. Old-engine readings serve as weak pseudo labels for the other training-book boards.
- Held out: the 19 books in `data.HOLDOUT` (Colle, Smirnov, the Master Chess series, Averbakh, Batsford Openings, 1001 Sacrifices, Chess Middlegames, Silman, Korchnoi, both 100 Endgames, Tactics Time, both Blindfold books, Comprehensive Rook Endings, Desert Island, both My System scans, Nunn's Understanding Middlegames, Hellsten's Endgame Strategy) and 6 piece sets (`HOLDOUT_SETS`). None of them is trained on.
- Train: `python tools/piece-model/train.py --out tmp/piece-data/runs/v3 --steps 30000 --batch 8 --real 0.45 --workers 5 --cache --grid` (RTX 3050 4 GB laptop GPU, about 33 s per 100 steps, under 3 hours). Big-jitter crops (frames off by up to 2.6 squares) teach the grid head; their classes carry no weight.
- `average.py OUT.pt CKPT...` averages late checkpoints of one run (stochastic weight averaging).
- Export: `python tools/piece-model/export.py CKPT models/piecenet.onnx --mask`.

### Testing tools

- `score.py PRED.jsonl [--detail]`: boards exactly right against the held-out hand labels, also for the old engine. `e2e.ts BOOKS_DIR MODEL.onnx OUT.jsonl` is the app path end to end (render, find, correct, read, finish) on the labelled pages. `pipeline.py CKPT OUT.jsonl` is the same reading in Python from the old engine's frames (`wide.ts` makes the pictures), fast on the GPU; `--tta` averages nudged frames (+1 board, five times the cost, not used).
- `sweep.ts BOOKS_DIR MODEL.onnx OUT_DIR [--pages 6]`: every book, up to 6 pages with diagrams each, read by the model and by the old engine side by side (books that fail to open, boards only one reader keeps, unread boards, disagreements), with board crops for review.
- `errors.py`, `zoomsq.py`, `pipe_sheet.py`: sheets of the wrong squares. `cut_score.py synth CKPT` and `cut_real.py`: cut-outs against true silhouettes and side by side on real books.

### Results

Held-out test: 264 hand-labelled diagrams from 22 books never trained on (12 per book, spread over each book). "Right" means all 64 squares right.

| Reader | Boards right | Wrong squares | Not found or unread |
|---|---|---|---|
| main's engine: fenshot tile model | 173 (65.5%) | 386 | |
| main's engine with per-book glyphs (what main ships) | 201 (76.1%) | 271 | |
| board model, app path (`e2e.ts`), first version (step 4000) | 248 (93.9%) | 39 | 5 unread |
| board model v4 + whole-square frame search, app path | **259 (98.1%)** | **6** | **0** |

- The 5 boards still wrong with v4 are degraded beyond easy reading: two My System squares in a dithered scan (a rook's colour, a pawn read as a bishop), a Batsford corner rook and pawn lost in scanner noise, a Batsford queen's colour, and a faint mark in Delavilla read as a rook.
- Model versions: v3 is 30k steps from scratch (`runs/v3/final.pt`); v4 (`runs/v4/final.pt`, shipped) is 6k steps at a low learning rate from the average of v3's steps 23k to 29k, adding stars and triangles to the marks. On the faster Python test (`pipeline.py --lattice`) v3 final gets 260/264 and v4 261/264.
- Whole-square frame search (`readBoard`): when the grid head does not settle (it still points 0.12 of a square away, has moved 0.75 squares, or has bent the frame out of square), the found frame is also tried shifted by one or two whole squares each way, and the frame the head is surest of wins. A board finder's frame off by whole ranks looks almost like the right one, and the head alone only crept toward it (two Blindfold boards were two ranks off). On the test pages this costs about 3% more looks.
- All 80 books (`sweep.ts`, up to 6 pages with diagrams each, against the old engine): every book opens. Three books have no diagrams on the pages tried and none to find (500 Pirc Miniatures and Nimzowitsch Move by Move are text-only, Chess Challenge Programme is a flyer). Invisible Chess Moves prints its diagrams in a broken chess font: the PDF itself draws plain letters, so no image reader can read them (reading the text with the font's letter map would be a separate feature). One Aagaard EPUB page draws a board from two half pictures; both readers flag it for review. With v4: 1,083 boards on 76 books. The model reads every board the old engine reads plus four it misses (a scan-cut Batsford board, three on one Mastering Chess Middlegames page), leaves none unread but true kingless diagrams (24, most of them empty visualisation boards; the old engine leaves 8 more unread), and keeps no phantom boards (the first sweep found one frame straddling two 1001 Sacrifices diagrams, fixed by dropping overlapping frames). Of 427 squares where the two disagreed, the model was wrong once (a ★ read as a queen, fixed in v4); the old engine was wrong in all the others. In The Ultimate Chess Puzzle Book puzzle 640, the white queen and rook are printed solid like black pieces; the model reads them as white, as the book's solution confirms.
- Cut-outs on synthetic boards with exact silhouettes (held-out piece sets): engine `cutPiece` mean IoU 0.746, 6.7% good (IoU 0.9 or more), 19.7% broken (under 0.7); model 0.893, 73.4% good, 3.8% broken. On hatched dark squares, broken cut-outs fall from 33% to 4%. Side-by-side sheets on real books are in `tmp/piece-data/cut/real-sheets/`.
- Speed (not yet worked on; accuracy came first): about 2 to 3 seconds per look in onnxruntime-web wasm on one thread, one or two looks per board, so a page with two diagrams takes about 5 to 10 seconds after the model loads. The file is 142 MB. A smaller backbone, int8 quantisation, more threads or WebGPU are the obvious next steps.

### Follow-up identified at the Opus checkpoint

1. Speed and size (see above), then time it on the Pixel.
2. The worker no longer learns per-book glyphs; the code is still in `glyphs.ts` for the old reader. Remove it once the model path is accepted.
3. More hand labels from hard styles (dithered and noisy scans) and another fine-tune; the remaining errors are all there.

## Session checkpoint, 2026-12-06: recognition performance

The Windows and Android Tauri builds use the compact PieceNet model on `piece-model`. The current Android APK was signed and installed in place on the owner's Pixel 9 over Wi-Fi. The owner reported **1 to 2 seconds per page turn** after the native inference and read-ahead update, down from about **7 seconds** on the prior WebAssembly-only build. This is a real-use report. Controlled cold-page, startup, memory and battery measurements on the physical phone are still open.

### Current reader path

- **Page display.** `src/main.tsx` gets the printed image independently of diagram recognition and warms the next image. `book.ts` encodes the printed page directly from the MuPDF pixmap. The renderer starts on demand, and OpenCV loads when recognition first needs it. Page turns remain available while the boards are being prepared.
- **Recognition and cached art.** PieceNet reads the grid, all 64 square labels and the piece silhouettes for each new diagram. The library collects reusable piece artwork from confidently read pages and caches completed readings on disk. Existing version 8 readings, diagram IDs and saved corrections remain usable. Model failures leave the printed page readable and allow a fresh attempt on the next visit.
- **One page of read-ahead.** After the current page is ready and has stayed open for 1.4 seconds, `src/local/library.ts` can recognise the next page. Turning to it keeps its in-flight work. Jumping somewhere else or hiding the app cancels the speculative read. A running model call can finish before cancellation takes effect. Read-ahead leaves reading progress alone. The older upfront whole-book artwork scan and per-book glyph learning are off the active path.
- **Android inference.** `androidModel.ts` and `BoardInference.kt` pass the same compact ONNX model and board crops through an origin-scoped binary WebView bridge. ONNX Runtime Android 1.26.0 runs the model on the CPU with two threads and thread spinning disabled. Windows and the browser use the WebAssembly worker, which is also the Android fallback. The runtime releases its model session or worker after 45 seconds of inactivity.
- **Packaged worker startup.** Tauri blocked the first optimized build's nested worker. The app window now starts the WebAssembly inference worker and gives the rendering worker a `MessagePort`. Verify recognition in a packaged app as well as in Chrome when changing this path.

### Model and validation

- **Model size.** The full v4 export is `models/piecenet.onnx` (142,290,088 bytes). The app bundles `models/piecenet-compact.onnx` (36,213,439 bytes, **74.5% smaller**). `tools/piece-model/quantize.py` applies static per-channel INT8 quantization to selected layers. It used 16 sampled boards from the synthetic training cache for this artifact. Only one copy of the compact model is bundled. The APK grew from 63.5 MB to 91.1 MB when the native runtime was added.
- **Rebuild the model** in the training environment from the repository root. Start with the v4 checkpoint and the synthetic cache described above. Keep weights, private books and extracted art in the ignored local folders.

  ```powershell
  New-Item -ItemType Directory -Force models | Out-Null
  python tools/piece-model/export.py tmp/piece-data/runs/v4/final.pt models/piecenet.onnx --mask
  python tools/piece-model/quantize.py models/piecenet.onnx models/piecenet-compact.onnx
  ```

  The verified compact model has SHA-256 `E8FFD64BFC29D7D6C8E461ED42664F6749F72C3116A37D7A4E10CAAE7FB68452`.

| Reader | Exact boards out of 264 | Wrong squares | Missing or unread |
| --- | ---: | ---: | ---: |
| `main` tile model with book glyphs | 201 (76.1%) | 271 | |
| Opus v4, full precision | 259 (98.1%) | 6 | 0 |
| Compact v4, INT8 | 258 (97.7%) | 7 | 0 |

- An exact board has all 64 squares right. In a separate check covering 1,778 synthetic piece cutouts, mean silhouette IoU was 0.888 for full v4 and 0.886 for compact v4. The Android runtime change and read-ahead use the same compact weights. The 264-board score comes from the model comparison runs. The Android emulator test verified the packaged native path with a synthetic PDF and showed a playable board on a prefetched turn.
- **Timing evidence.** In an x86 Android emulator, native model calls took about 0.3 to 0.8 seconds each. One diagram can need several calls. In the first optimization pass, a Windows Chrome test on a scanned PDF measured a median of 271 ms to display the printed image on five uncached jumps, compared with 1,842 ms on `main`. Those Windows measurements cover the page image, and cold board recognition still took seconds. A later Windows browser check showed the printed page and three playable boards in 185 ms after read-ahead had finished. These benchmarks are separate from the owner's reported Pixel page-turn timing.

### Builds and checks

| Build | Published in GitHub release `v0.2.0` |
| --- | --- |
| Windows x64 NSIS installer, unsigned | `Chessleaf_0.2.0_x64-setup-unsigned.exe` (local: `src-tauri/target/release/bundle/nsis/Chessleaf_0.2.0_x64-setup.exe`) |
| Android arm64 APK, debug-key signed, versionCode 2000 | `Chessleaf-0.2.0-arm64.apk` (local: `dist-app/Chessleaf-0.2.0-arm64.apk`) |

- Build and signing instructions are in the [README](README.md#build-the-apps). The APK is signed with the same local Android debug key as 0.1.0 (certificate SHA-256 `56a4826d…8897`), so it installs over 0.1.0 in place. The release also carries `SHA256SUMS.txt`.
- The board-model work was merged to `main` through PR #1. A code review of the branch led to these fixes. The diagram-reading hint shows its ellipsis again; it had a stray Windows-1252 byte. Unreadable saved analysis no longer blocks a page's diagrams. Cached readings and cutouts from every older art version are cleaned up, along with the retired glyph files. Hiding the app keeps a read-ahead the reader has already turned to. A page's MuPDF render is freed once recognition has copied its pixels. A crashed engine worker is restarted, and books are opened again in it.
- Checks on the 0.2.0 code: TypeScript, 41 unit tests, the board and engine browser suite (21; the first test in each cold worker timed out once and passed on rerun), and the reader suite against a production build (`vite preview`), including the scanned Dvoretsky test on desktop and Pixel viewports. Against the dev server, the reader suite's OPFS test still times out waiting 5 seconds for "Choose a book" on a cold start; this is the known dev-mode slowness, not a regression. The packaged Windows 0.2.0 app read Colle pages 11, 54, 122 and 127 (3, 1, 1 and 1 boards, mean confidence 0.97, no errors) in 2.7 to 9.8 seconds cold. The 0.2.0 APK was not installed on the phone in this session. Earlier comparison output is in `tmp/piece-data/e2e-q8.jsonl`, `tmp/opt-reader-benchmark-final.log` and `tmp/opt-native-reader.log`.

## Session checkpoint, 2026-12-06: credits and the Lichess post

- Piece-art credits for PieceNet's training sets and fonts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#piece-art-used-to-train-piecenet), with a pointer in the README (commit `f1399b6`).
- The owner published a Lichess blog post about Chessleaf and PieceNet: <https://lichess.org/@/Fingolfin7/blog/chessleaf-making-chess-book-diagrams-playable/aU2Vca7k>. The draft and its figures stay in the ignored `tmp/blog/` because they include crops from the private test books.
- The post's hero image is a still of the 0.2.0 Windows build on Silman's *How to Reassess Your Chess*, page 25 (Diagram 11), with Nxf7 played. It was captured by starting `src-tauri/target/release/chessleaf.exe` with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9342` and driving it through Playwright over CDP. The Nxf7 arrow was overlaid for the picture; the app has no move arrows. The test move was removed from the saved analysis afterwards.
- The owner's installed Windows app (`%LOCALAPPDATA%\Chessleaf`) was updated to 0.2.0 from the release installer on 2026-12-07. The README links the Lichess post.

## 2026-12-08: Android launcher icon

- The APK had shipped Tauri's default launcher icon since the first Android build: `tauri icon` had written the leaf set to `src-tauri/icons/android/`, but `src-tauri/gen/android/app/src/main/res/` still held the defaults from `tauri android init`. The leaf mipmaps and the adaptive icon (`mipmap-anydpi-v26`) are now in the Android project, with a teal (`#285E60`) adaptive background in place of white; Tauri's unused default drawables were removed. If icons are regenerated with `npx tauri icon`, copy `src-tauri/icons/android/*` into that `res/` folder again.
- The 0.2.0 APK was rebuilt from `main` with only this change (same version, versionCode 2000, same debug key) and replaced `Chessleaf-0.2.0-arm64.apk` and `SHA256SUMS.txt` in release `v0.2.0` (new APK SHA-256 `b3dcdce7…25a34ea`). The `v0.2.0` tag still points at the older commit. It was installed over the phone's 0.1.0 (versionCode 1000) over Wi-Fi with `adb install -r`, keeping the library; the icon was checked inside the APK, not yet on the phone's launcher.

## Session checkpoint, 2026-12-08: MOBI, live AI reading, easier AI settings (Opus 5.5)

The owner asked to confirm or correct the README's two unchecked claims: MOBI import and AI passage reading in the apps.

### MOBI

- No MOBI is in the test library, so one was built in the session scratchpad from the first two chapters of the Delavilla EPUB. The generator is a small Python script (uncompressed PalmDOC, images as PDB records, `<img recindex="00001">`). Neither the script nor the book is in the repo.
- Opened through the app's engine in Node (`openBook`, `renderPage`, `readPage` with the compact model): 42 pages, diagram images resolve from their records, 95 boards read on 31 pages, 8 unread, 3 flagged for review. The README claim holds.
- Not covered: Kindle files with HUFF/CDIC compression or KF8-only files. MuPDF's MOBI support may not read those, and none was available to try.

### Live AI reading (owner approved two reads, Codex sign-in, `gpt-6-luna`)

Both reads used the new Windows build against the owner's library, on the Dvoretsky PDF with image crops only.
- Diagram 1-2, page 18, "1 Ka6! Ka8 2 b6 Kb8 3 b7+- Note that 1 Kc6?! ... 4 Ka6!, etc." (5 printed lines, two parenthetical sidelines): 15 seconds. The transcription was exact, figurines included, and both sidelines were attached correctly. **No moves were shown**, though: the model marked the alternative first move `1 Kc6?!` as a second main line from the start, and `lineTree` withholds ambiguous main lines. Here that withheld the whole tree, so the reader got nothing. Whether a later main line from the same position should be demoted to a sideline with a warning, rather than withheld, is the owner's call. The draft is in `books/<id>/drafts/` for a day if it needs replaying.
- Diagram 1-6, page 19, "1 Rf4?? Kg5! White resigned.": 9.6 seconds, both moves verified, Save offered. It was not saved: saved passage links have no delete route, so a test link would have stayed in the library.

### AI settings (owner: "too frustrating to find the ai settings")

- `src/Settings.tsx`: **AI passage reading** is now the first section of Settings, with a heading and a status line (Off / On with model / Not connected yet). The provider labels are clearer: "Off: local reading only", "ChatGPT sign-in (Codex)", "OpenAI API key". The passage panel's button is now **AI settings**.
- The "Open Codex sign-in" link did nothing in the Windows app: Tauri opens no new windows for `target="_blank"`. `tauri-plugin-opener` / `@tauri-apps/plugin-opener` now open the page in the system browser (`openExternal` in `src/ai.ts`). The capability allows `https://auth.openai.com/*` only; another URL is refused, which was checked in the built app.
- **Sign in with ChatGPT** starts the device login and opens the browser. The code has a Copy button. The dialog polls by itself at the login's interval and, once connected, saves provider `codex` with the chosen model. The old Check sign-in → Save settings sequence is no longer needed, though Check sign-in remains. The owner signed in this way in the Windows build.
- Checks: `tsc`, 41 unit tests, and the reader suite's AI settings test on desktop and Pixel against a production build (`vite preview`; the dev server timed out cold as before). The Windows release build was rebuilt from this working tree. This overwrote the local `Chessleaf_0.2.0_x64-setup.exe`, which is not the installer in release `v0.2.0`. The installed app in `%LOCALAPPDATA%\Chessleaf` was not updated. The Android build was not rebuilt with these changes.

### Blank diagrams from a cached page whose art was deleted (fixed)

- Dvoretsky page 18 (`page-17-v8.json`) referred to `p17-b*-v8-*.png`, which were gone. Its boards drew blank, the pinned board included, though they still played. The cause: on 2026-12-06 at 23:32 the older 0.1.0 app (art version 7) was opened on the PC and read that page again. Its cleanup removed every other art version of a page, newer v8 files included (`01837bc`, since replaced by a cleanup of older versions only). The v8 app then trusted its cached reading.
- `processPage` (`src/local/library.ts`) now checks that every picture a cached page refers to (original, background, sprites) is on disk, once per page per run (`artChecked`), and reads the page again when one is missing. Diagram IDs stay the same, and the stale v7 reading and art are cleaned up on the way. Test: `tests/unit/cachedArt.test.ts`. 43 unit tests pass. In the rebuilt Windows app, Dvoretsky page 18 was read again with the same three IDs and draws all three boards.

## Release 0.2.1, 2026-12-08

- Version 0.2.1 (Android versionCode 2001) is commit `d831db0` plus the version bump: AI settings first in Settings with browser sign-in (`fa431cc`), cached pages whose pictures are missing read again (`d831db0`), and the leaf launcher icon on Android (`5e70806`). Tag `v0.2.1`; GitHub release `v0.2.1` carries `Chessleaf-0.2.1-arm64.apk` (SHA-256 `2df6c160…4024f0e0`, debug key `56a4826d…8897`), `Chessleaf_0.2.1_x64-setup-unsigned.exe` (`2093828d…28b57866`) and `SHA256SUMS.txt`.
- Checks before the build: `tsc`, 43 unit tests. The 0.2.1 APK was installed over 0.2.0 on the Pixel 9 over Wi-Fi with `adb install -r`. The installed Windows app in `%LOCALAPPDATA%\Chessleaf` was updated to 0.2.1 afterwards with the release installer (`/S`), with the owner's OK. Tauri's installer closes every running `chessleaf.exe`, including a test build from `src-tauri/target/release`.
- Open owner decision from the live AI test: when the model returns an alternative first move (Dvoretsky 1-2, "1 Kc6?!") as a second main line, `lineTree` withholds the ambiguous main lines and the reader is shown nothing. Demoting the later line to a sideline with a warning would show the passage.

## 2026-12-08: study panel and passage linking layout

The owner found the side panel's spacing poor, mostly while linking a passage (board, a 3x2 grid of large action tiles, then a bordered card whose close button wrapped onto its own line and whose controls sat below the fold).

- **Action row** (`src/style.css`): the six diagram actions are one compact row on every layout, the board's controls (Undo, Reset, Enlarge) then a thin rule then the tools that open below (Correct position, Follow a line, Link passage). Labels and accessible names are unchanged.
- **Passage section** (`src/PassagePanel.tsx`, `src/passages.css`): a flat section of the panel, not a card. Title and an icon close button share one row. Before a selection: one hint while the page is in selection mode, otherwise a full-width "Select the passage on the page" button. Selected areas are shown full width (readable crops) with an icon remove button and a dashed "+ Add another area". The model choice is one line ("Read with <model>" or "No AI model connected: local reading only", plus an AI settings link). Busy, error and warning messages are grouped callouts. **Read passage / Read again**, **Read locally** (only when a model is in use) and **Save passage link** (only once there are verified moves) stick to the foot of the panel while the reading above scrolls.
- **Board room**: with a passage or line open, a side panel's board shrinks in a short window (`:has(.passage-panel, .notation-panel)`, at least 200px), and the phone sheet's board to 28dvh. Tall windows are unchanged. Docked at the bottom, header, actions and tools now stack beside the board instead of three columns.
- **Local reading notes** (`src/local/passages`): an unreadable scanned selection now gives one note (no local OCR in the apps; type or paste, or connect a model) instead of four overlapping ones, and the notes no longer mention OCR.
- Checked with screenshots of the dev build on Dvoretsky page 18 (desktop right and bottom dock, a 1000x720 window, Pixel width), `tsc`, 43 unit tests, the board and engine suite (21) and the reader suite against `vite preview` (6, desktop and Pixel; against the cold dev server it times out as before). Not yet in an installed app or a release.

## Release 0.2.2, 2026-12-08

- Version 0.2.2 (Android versionCode 2002) is the study panel redesign (`adccb2c`) plus the version bump. Tag `v0.2.2`; GitHub release `v0.2.2` carries `Chessleaf-0.2.2-arm64.apk` (SHA-256 `3500c379…`, debug key `56a4826d…8897`), `Chessleaf_0.2.2_x64-setup-unsigned.exe` (`5201a6fa…`) and `SHA256SUMS.txt`.
- Checks: `tsc`, 43 unit tests (the board and reader browser suites ran on `adccb2c`). The APK was installed over 0.2.1 on the Pixel 9 with `adb install -r`. The test build running from `src-tauri/target/release` was closed first, and the installer was run silently (`/S`): the installed Windows app in `%LOCALAPPDATA%\Chessleaf` went from 0.2.0 to 0.2.2.

## 2027-01-01: the whole piece set on opening, and removing a book

- **Collecting the pieces** (`LocalLibrary.findPieces` in `src/local/library.ts`, `src/PieceSearch.tsx`). Opening any book, new or old, without a whole cutout (score at least `WHOLE_CUTOUT`) of all twelve pieces reads its pages from the opened page on and round again until the set is whole. Pages with a current cached reading are passed over, so it resumes where it stopped. A card with a progress bar (a slim bar on a phone) shows pieces found and pages checked; hiding it does not stop the search. Newly found cutouts fill in the boards already on screen.
- **It gives way.** Any engine work the reader waits for aborts the page being searched, which is taken again afterwards. It rests while the app is hidden. On Dvoretsky, uncached pages took 12.1, 13.7 and 16.2 s with the search running and 10.1, 13.2 and 14.7 s without. Pages read only for their pieces keep no full-page picture.
- **Books that never show a whole set** are read through once; `piece-search.json` in the book's folder then records `finished` and the reader is told which pieces are missing. Pages that fail are listed there and not tried again. Five failures in a row stop the search until the next opening, which goes on past them. A new `ART_VERSION` starts it over. *500 Pirc Miniatures* has no diagrams and finishes in about 50 s.
- **Removing a book** (trash button in Your books). The choice is Chessleaf only, or the book file as well. Removal deletes the book's folder: the app's copy, readings, corrections, analysis and linked passages.
- **The book file** (`src/local/originals.ts`). Windows now opens books through Tauri's dialog and records the path in `original.json` (never synced); `recycle_book_file` (`src-tauri/src/originals.rs`) checks the file's SHA-256 against the book and moves it to the Recycle Bin. With no recorded path (books opened before 0.2.3, or synced ones) or a moved file, the reader points to it. Android always asks, through `MainActivity`'s `deleteBookFile`, and deletes for good. Backing out or choosing a different file removes nothing.
- **Sync.** A removed book is listed in `sync/removed.json`. Its records are forgotten rather than marked deleted, and sync neither sends it back nor touches the other device's copy. Opening the book again clears the mark, and its notes return from the other device.
- Checks: `tsc`, 50 unit tests, the board and engine suite (21), the reader suite against `vite preview` (8), and a Rust test of the recycling. In a Windows build with a separate app ID: known path, cancel, wrong file, and a moved file. In an Android 16 emulator (x86_64 debug build): cancel, wrong file, right file, and a completed search. Not tried on the Pixel 9. In the emulator's old WebView (133) the bottom inset is 0, so the phone bar sits under three-button navigation there.
- Version 0.2.3 (Android versionCode 2003).
- The 0.2.3 installer (`e6b39dd6…`) and the signed APK (`f81adcd7…`, debug key `56a4826d…8897`) were built from `4b7f7bd`, whose CI passed, and are in the ignored `dist-app/`. The installed Windows app went from 0.2.1 to 0.2.3 and opened the owner's library. The GitHub release `v0.2.3` is published at `4b7f7bd` with both installers, and the uploaded digests match.
- After the builds, `src-tauri/target` and the Android `build` and `jniLibs` folders (about 15 GB) were deleted at the owner's request, and all installers moved to `dist-app/`. The next build compiles from scratch.
