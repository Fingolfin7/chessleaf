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

## Local development

Checkout: `C:\Users\mushu\Documents\Programming\TS\chessleaf`

Private test PDF: `C:\Users\mushu\Desktop\Dvoretskys-Endgame-manual-2nd-edition.pdf`. Never commit it or its images. Printed page15 is PDF index18. The user has also browsed later pages; preserve their browser progress.

Start: `.\run.ps1 -Lan`; local launcher config in ignored `.chessleaf/launcher.json` remembers the private PDF.

Run `.\.venv\Scripts\python -m pytest -q` and `npm run build`. Browser configs cover the board, reader, and mocked linking. `playwright.live.config.ts` runs the actual PDF integration in an isolated local data directory when `CHESSLEAF_TEST_BOOK` is set.

Dependencies changed: `opencv-python` replaces `opencv-python-headless` to match RapidOCR requirements. Both should not be installed simultaneously. Runtime now also needs `httpx`, `cryptography`, and `rapidocr_onnxruntime`.

Session pairing token and provider credentials are private, never log or commit them. All auth tests use synthetic credentials. Existing source repo is private: https://github.com/Fingolfin7/chessleaf .
