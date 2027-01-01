<p align="center"><img src="public/leaf.svg" width="56" alt=""></p>
<h1 align="center">Chessleaf</h1>

Chessleaf is a chess-book reader for Windows and Android. Import a PDF, scanned PDF, EPUB, or DRM-free MOBI and play on the author’s printed diagrams. Correct a position, follow a passage, or save your own variations. Stockfish can analyze a position on the device when you turn it on.

![Chessleaf on Windows opening Silman's Diagram 11 and playing Nxf7](docs/chessleaf-windows-walkthrough.gif)

[Watch the full Windows walkthrough (MP4)](docs/chessleaf-windows-walkthrough.mp4). The demo uses two diagram excerpts from Jeremy Silman's *How to Reassess Your Chess*.

Books, reading progress, diagram corrections, saved analysis, and linked passages live on the device. Reading, diagram recognition, and Stockfish work offline. The printed page can appear while its diagrams are being read. Chessleaf caches finished readings and reads one page ahead during a pause.

Diagrams are read by PieceNet, a model trained for Chessleaf on synthetic boards drawn with Lichess piece sets and classic chess fonts. Thanks to their artists; the [third-party notices](THIRD_PARTY_NOTICES.md#piece-art-used-to-train-piecenet) credit each set and font with its licence.

For the story behind Chessleaf and PieceNet, read [Chessleaf: Making Chess Book Diagrams Playable](https://lichess.org/@/Fingolfin7/blog/chessleaf-making-chess-book-diagrams-playable/aU2Vca7k) on Lichess.

## Build the apps

On Windows, install Node.js 22 or later, Rust 1.94 or later with the MSVC toolchain, Visual Studio Build Tools with **Desktop development with C++**, and WebView2.

The 36.2 MB compact board model the apps bundle is committed at `models/piecenet-compact.onnx`. To reproduce it from the full v4 checkpoint and synthetic training cache, follow the [model export and quantization steps](HANDOFF.md#model-and-validation). Android uses native ONNX Runtime when supported by the installed WebView. Windows, browser development and the Android fallback use WebAssembly.

Run the following in PowerShell from the repository root.

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
npm ci
npm run app
```

Use `npm run app:build` to create the Windows NSIS installer. The build writes it under `src-tauri/target/release/bundle/nsis/`.

For Android, install SDK Platform 37, Build-Tools 36.0.0, NDK 27.1.12297006 and a JDK. The arm64 build below targets recent phones such as the Pixel 9.

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\27.1.12297006"
$env:JAVA_HOME = "C:\path\to\PyCharm\jbr"  # Use your installed JDK path.
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
npm run app:android -- --target aarch64
```

The unsigned APK is written to `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`. Align it with `zipalign -P 16 -f 4`, sign the aligned APK with `apksigner`, and verify it with `apksigner verify` before installing. Use the same signing key as the installed copy for an in-place update with `adb install -r`.

The [handoff](HANDOFF.md#builds-and-checks) lists the latest local installer and signed APK. The old React Native prototype lives in [android-app](android-app/README.md).

## Sync over Wi-Fi

1. Connect the Windows computer and Android phone to the same Wi-Fi network. Open Chessleaf on both.
2. On Windows, open **Settings** and enable **Let my phone sync with this computer**. If Windows Firewall prompts you, allow access on private networks.
3. On Android, open **Settings**, choose **Scan the code**, and point the camera at the Windows QR code. To pair manually, enter the computer address and pairing code, then select **Pair and sync**.

Once paired, the phone syncs when Chessleaf opens and when you select **Sync now** while the Windows app is open. Books copy automatically. When both devices change the same reading place, correction, analysis, or passage, the later edit wins. Removing a book on one device leaves it on the other.

## Optional AI for reading passages

Chessleaf can read supported notation from the book’s text layer or from text you paste. For model-assisted reading, open **Settings**. **AI passage reading** is the first section.

- **ChatGPT sign-in (Codex):** select **Sign in with ChatGPT**. The sign-in page opens in your browser. Enter the code Chessleaf shows, and the app connects and saves the setting by itself.
- **OpenAI API key:** enter your key and select **Save settings**.

The status line at the top of the section shows whether a model is connected. When you ask a model to read a passage, Chessleaf sends the selected excerpt and starting position to OpenAI. Every move it returns is replayed from the diagram before it is shown. A line the model attaches ambiguously is held back rather than guessed. Credentials stay on the device where you configured them.

## Development checks

```powershell
npx tsc -b
npm run test:unit
npm run build
cargo check --locked --manifest-path src-tauri/Cargo.toml
npm run test:e2e
```

`npm run build` writes the frontend used by both installs to `dist/`. `npm run dev` runs that frontend on port 5174 using an origin-private filesystem (OPFS) in the browser. Playwright uses Chrome and separate browser contexts. Set `CHESSLEAF_TEST_BOOK` to the local Dvoretsky test PDF to run the optional scanned-book test. The browser suite also runs with a generated PDF. Keep private books and their extracted art out of source control.

See [third-party notices](THIRD_PARTY_NOTICES.md) and the [Chessleaf license](LICENSE).
