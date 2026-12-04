# Notes for coding agents

Chessleaf is a local-first chess-book reader: one React UI in Tauri 2, shipped as a Windows app and an Android app. Books are read on the device by a TypeScript engine on WebAssembly (`src/engine/`) behind an on-device library (`src/local/`). There is no server any more.

## Working rules

- `HANDOFF.md` is the running checkpoint between sessions and agents. Read its latest "Session checkpoint" section and "Next work" first, and update it before you stop.
- Git: commit straight to `main` and push to the private repo `Fingolfin7/chessleaf`. No feature branches, except the worktree a delegated task is given.
- The test library is `C:\Users\mushu\Videos\Chess\Books` (about 80 PDFs and 2 EPUBs). It is private: never commit books, pages or images cut from them. `tmp/` is ignored and is the place for scratch output.
- AI features use the user's own OpenAI key or Codex sign-in. Do not make live model calls without asking the user first; tests use fake responses.
- Parallel checkouts: set `CHESSLEAF_PORT_OFFSET` so Playwright servers in different worktrees do not share a port.

## Checks

- `npx tsc -b`, `npm run test:unit`, `npm run build`.
- Browser suites: `npx playwright test --config playwright.board.config.ts` and `--config playwright.reader.config.ts`.
- Piece pictures: `npx tsx tools/sprite-audit.ts <books dir> tmp/sprite-audit/<name> [--shard i/n] [--only part,part]` measures cut-outs on every book. Compare against a run from before your change.

## Windows app

- `npx tauri build --debug --no-bundle` (stop a running `chessleaf.exe` first). Rust is in `%USERPROFILE%\.cargo\bin`.
- To drive it, start `src-tauri\target\debug\chessleaf.exe` with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and attach Playwright with `connectOverCDP("http://127.0.0.1:9333")`.
- The app holds the user's real library (`%APPDATA%\app.chessleaf.reader`). Undo anything you change there, such as test moves saved as analysis.
- In Git Bash, arguments starting with `/api/` or `/sdcard/` get rewritten into Windows paths; set `MSYS_NO_PATHCONV=1` for those commands only (it breaks `cmd //c` path arguments).

## Android

- Environment: `ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk`, `NDK_HOME=%LOCALAPPDATA%\Android\Sdk\ndk\27.1.12297006`, `JAVA_HOME=C:\Program Files\JetBrains\PyCharm 2025.1\jbr`, Rust on `PATH`.
- Emulator build: `npx tauri android build --debug --apk --target x86_64`.
- Phone build: `npx tauri android build --apk --target aarch64` (release; the debug build is over 200 MB of symbols). Then sign it with the local debug key: `zipalign -f -p 4` and `apksigner sign --ks %USERPROFILE%\.android\debug.keystore --ks-pass pass:android --key-pass pass:android --ks-key-alias androiddebugkey`, both from build-tools 36.0.0.
- The user's phone is a Pixel 9 (Android 17), adb serial `46130DLAQ000LG`, with USB debugging authorized for this PC and wireless debugging on. adb is `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`. Over Wi-Fi, `adb mdns services` shows the current port (it changes), then `adb connect <ip>:<port>`; no pairing code is needed.
- The installed app holds the user's own books and study data. `adb install -r` keeps it; never uninstall or clear app data without asking.
- Debugging the WebView: `adb forward tcp:9334 localabstract:webview_devtools_remote_<pid>` and talk raw CDP over WebSocket (Playwright cannot attach to an Android WebView).
