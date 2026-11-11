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

1. Test a real account connection and direct vision reading of an annotated scan. Provider behavior is covered with mocks. A live run requires the reader to connect their own account in Settings.
2. Test physical-phone use and review the passage flow on dense, multi-column pages and books with older notation.
3. Improve correction for uncertain positions and branch starts. Compare vision output to the actual printed passage because legal replay alone cannot verify the transcription.
4. Evaluate automatic association after the manual linking flow is reliable across more books.

## Session checkpoint, 2026-11-11 (Fable, paused mid-task)

Branch `fable/recognition-editor-textlayer`, pushed. Only recognition is changed so far; everything else below is designed but not started.

### Done on this branch

- Surveyed 8 sampled pages from each of the 80 books in `C:\Users\mushu\Videos\Chess\Books`. Old detector: 695 diagrams, 28 books with none. New detector: 1,216 diagrams, 7 books with none.
- `server/recognition.py`: diagrams are now found from the 8x8 light/dark pattern itself (`pattern_candidates`), so faint frames, coloured squares, hatching, and coordinates outside the board all work. `refine_grid` snaps to the printed square edges, `_settle` steps off two-square misalignments, `grid_quality` scores a grid from square corners. The old outline finder (`board_candidates`) is kept as a second source and as an alternate crop for doubtful reads.
- `detect_boards` now also returns `uncertain` (square names with confidence under 0.7), a conservative Black-at-bottom guess (`facing`), and puts clear grids that could not be read into `diagnostics["unread"]`. Nothing consumes `uncertain` or `unread` yet.
- `page_scale` upscales small-format pages (long side at least 1200 px). Page cache bumped to `page-N-v3.json`, so every page is recognised afresh. No saved links existed in the real library, so nothing was lost.
- 96 Python tests pass. No new tests yet for the new detector functions. Frontend untouched; `npm run build` and Playwright not re-run.

### Known recognition gaps

- The tile classifier (fenshot, trained on screenshots) misreads some print fonts. Worst case seen: Gambit-style books (Nunn), where shaded white queens and bishops are read as black. Flattening the hatching does not help, and ink-density colour checks cannot separate shaded white queens from black ones (both tried and removed). Best next idea: glyph voting, where identical piece shapes across a book must share one label.
- Still nothing found in: Tactics Time (Brennan & Carson; boards stretched non-square to fill the page), Invisible Chess Moves (diagrams are a chess font that MuPDF renders as letters). The other five zero books had no diagrams on sampled pages.
- Five books lost one diagram each on sampled pages versus the old detector (Marin Pirc, Complete Endgame Course, Taming Wild Chess Openings, Silman Endgame Course, Ultimate Puzzle Book). Not yet investigated.
- More diagrams are flagged `needsReview` (268 to 416), mostly newly found ones in rough scans.

### Agreed with the user this session, not started

1. **Position correction editor.** Server: `PUT /api/books/{id}/diagrams/{diagramId}` taking image-order placement, orientation, and turn; re-run `recover_art` from the saved page image with the corrected labels under a fresh asset prefix; store in `corrections.json`; apply in `process_page` so `linked_passages` sees the corrected FEN. Frontend: editor over the original print with a piece palette, uncertain squares highlighted, flip board, side to move. Show `unread` diagrams as "needs correction". Persist the "To move" choice the same way (it is lost on reload today).
2. **Save the reader's own analysis.** Per-diagram move tree with variations, autosaved and restored. Plan: `Board` reports user moves with its full path; `main.tsx` keeps a tree keyed by root FEN; `PUT /api/books/{id}/analysis/{diagramId}` re-validates legality server-side. "Follow a line" must replay from the diagram root instead of loading a mid-line FEN.
3. **Keep artwork per book.** Book-level sprite pool (`sprites.json`, best cutout per piece, from confident reads only) merged into every page response, plus a background scan on open that samples pages until all twelve pieces are found, so "no artwork for this piece" never appears.
4. **Library.** `GET /api/books` and a reopen list, so earlier books do not need re-uploading. Also stop re-saving a duplicate upload when the same file is opened again.
5. **Text-layer passage reading.** Use `page.get_text("words")` for highlighted rectangles when the page has real text, instead of OCR. Findings from 14 books: an OCR layer shows as text render type 3 or one image covering the whole page (Nunn, Marin Pirc, Hawkins); born-digital books vary: plain letters (New in Chess, 100 Endgames) work as is; ChessBase/Everyman figurines are private-use characters `U+E024`..`U+E028` in font `SPAriesFig`; Quality Chess figurines come out as Latin-1 symbols (`£`, `¤`, `®`, ...) and need a per-font map; some "text" PDFs are OCR of figurines (`lt:l`, `'ii'`) and must be treated as OCR.
6. **Live model test.** The user signed in: Settings shows provider `codex`, model `gpt-6-luna`, login present. A few real passage reads are approved. Not yet attempted.

Survey and probe scripts are in the session scratchpad, not the repo. Rebuild them if needed; the method is: sample pages, run `detect_boards`, write annotated pages and crop-versus-reading tiles, review by eye.

## Local development

Checkout: `C:\Users\mushu\Documents\Programming\TS\chessleaf`

Private test PDF: `C:\Users\mushu\Desktop\Dvoretskys-Endgame-manual-2nd-edition.pdf`. Never commit it or its images. Printed page15 is PDF index18. The user has also browsed later pages; preserve their browser progress.

Start: `.\run.ps1 -Lan`; local launcher config in ignored `.chessleaf/launcher.json` remembers the private PDF.

Run `.\.venv\Scripts\python -m pytest -q` and `npm run build`. Browser configs cover the board, reader, and mocked linking. `playwright.live.config.ts` runs the actual PDF integration in an isolated local data directory when `CHESSLEAF_TEST_BOOK` is set.

Dependencies changed: `opencv-python` replaces `opencv-python-headless` to match RapidOCR requirements. Both should not be installed simultaneously. Runtime now also needs `httpx`, `cryptography`, and `rapidocr_onnxruntime`.

Session pairing token and provider credentials are private, never log or commit them. All auth tests use synthetic credentials. Existing source repo is private: https://github.com/Fingolfin7/chessleaf .
