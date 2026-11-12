# Current development checkpoint

Updated 2026-11-11. This file records the model-assisted linking iteration following the first working prototype.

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

1. Improve piece reading on print fonts (see "Known gaps" in the latest checkpoint); glyph voting across a book is the leading idea.
2. Test physical-phone use and review the passage flow on dense, multi-column pages and books with older notation.
3. Improve correction for uncertain positions and branch starts. Compare vision output to the actual printed passage because legal replay alone cannot verify the transcription.
4. Evaluate automatic association after the manual linking flow is reliable across more books.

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

## Local development

Checkout: `C:\Users\mushu\Documents\Programming\TS\chessleaf`

Private test PDF: `C:\Users\mushu\Desktop\Dvoretskys-Endgame-manual-2nd-edition.pdf`. Never commit it or its images. Printed page15 is PDF index18. The user has also browsed later pages; preserve their browser progress.

Start: `.\run.ps1 -Lan`; local launcher config in ignored `.chessleaf/launcher.json` remembers the private PDF.

Run `.\.venv\Scripts\python -m pytest -q` and `npm run build`. Browser configs cover the board, reader, and mocked linking. `playwright.live.config.ts` runs the actual PDF integration in an isolated local data directory when `CHESSLEAF_TEST_BOOK` is set.

Dependencies changed: `opencv-python` replaces `opencv-python-headless` to match RapidOCR requirements. Both should not be installed simultaneously. Runtime now also needs `httpx`, `cryptography`, and `rapidocr_onnxruntime`.

Session pairing token and provider credentials are private, never log or commit them. All auth tests use synthetic credentials. Existing source repo is private: https://github.com/Fingolfin7/chessleaf .
