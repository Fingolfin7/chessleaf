# Chessleaf for Android

The Android reader uses React Native and Hermes. It shares Chessleaf’s chess rules, position and analysis types, and library API with the web reader.

Open **Chessleaf Studies** for two bundled sample pages. Tap a printed diagram to enlarge it, then tap a piece and a destination. **Variations** steps through the sample lines or saved passages on the current page. For your own books, connect to the hosted library or a running Chessleaf server and choose **Add a book**. The server renders and recognizes PDF, EPUB, and DRM-free MOBI files and stores reading progress and analysis.

For the local server, use `http://10.0.2.2:8766` in the standard Android emulator. On a Pixel on the same Wi-Fi, start Chessleaf with `..\run.ps1 -Lan` from this directory and enter the server’s LAN address and port in **Library connection**. The regular hosted library uses HTTPS and its existing password sign-in.

## Debug build

Use Node 22.11+, JDK 17, Android SDK Platform 36, Build-Tools 36.0.0, NDK 27.1.12297006, and CMake 3.22.1. Set `JAVA_HOME` and `ANDROID_HOME` to your installations. Run from `android-app`:

```powershell
npm ci
npm run typecheck
cd android
.\gradlew.bat :app:assembleDebug
```

The APK is at `android/app/build/outputs/apk/debug/app-debug.apk` relative to `android-app`. It includes the JavaScript bundle and native code for arm64 Pixel devices and x86-64 emulators. You can install it with `adb install -r app/build/outputs/apk/debug/app-debug.apk` from the `android` directory.

Stockfish, diagram correction, new passage links, social sign-in, and downloads of library books remain available in the web app. The bundled sample works offline.
