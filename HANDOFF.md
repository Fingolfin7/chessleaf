# Current development checkpoint

Updated 2026-11-11. This file records the model-assisted linking iteration following the first working prototype.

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
- Parent validator/router tests: 22 initially passed; new quote-grounding/duplicate-occurrence/mainline safeguards were added at checkpoint and need their updated run result recorded.
- Full new Python suite previously passed 71 tests before parent validator/router test additions.
- Production frontend build passed after latest model-first frontend changes.

## Next work

1. Run full Python suite, especially `tests/test_line_tree.py` after tightened source evidence. Fix any issues before claiming completion.
2. Exercise actual local API + frontend passage linking on the private PDF. Model-auth/provider behavior is mocked only; user must explicitly connect their own account before any live inference.
3. Update README/third-party notices, dependency/launcher installation behavior, and CI to include new linking checks.
4. Restart the local server if backend files changed after its startup. Current service on port8766 was launched from this chat; it serves built `dist`.
5. Build, push final implementation, monitor CI, and provide the user clear current limits.

## Local development

Checkout: `C:\Users\mushu\Documents\Programming\TS\chessleaf`

Private test PDF: `C:\Users\mushu\Desktop\Dvoretskys-Endgame-manual-2nd-edition.pdf`. Never commit it or its images. Printed page15 is PDF index18. The user has also browsed later pages; preserve their browser progress.

Start: `.\run.ps1 -Lan`; local launcher config in ignored `.chessleaf/launcher.json` remembers the private PDF.

Tests: `.\.venv\Scripts\python -m pytest -q`; `npm run build`; existing `playwright.board.config.ts` and `playwright.reader.config.ts`; new `playwright.linking.config.ts` (mocked providers).

Dependencies changed: `opencv-python` replaces `opencv-python-headless` to match RapidOCR requirements. Both should not be installed simultaneously. Runtime now also needs `httpx`, `cryptography`, and `rapidocr_onnxruntime`.

Session pairing token and provider credentials are private, never log or commit them. All auth tests use synthetic credentials. Existing source repo is private: https://github.com/Fingolfin7/chessleaf .
