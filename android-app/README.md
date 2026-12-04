# Chessleaf for Android (React Native prototype)

This directory preserves the earlier React Native reader. The supported Windows and Android builds share the Tauri app in `src-tauri/`. See the [Chessleaf README](../README.md) for build and sync instructions.

The prototype includes two offline sample pages under **Chessleaf Studies**.

## Prototype debug build

Use Node 22.11+, JDK 17, Android SDK Platform 36, Build-Tools 36.0.0, NDK 27.1.12297006, and CMake 3.22.1. Set `JAVA_HOME` and `ANDROID_HOME` and run the following from `android-app`.

```powershell
npm ci
npm run typecheck
cd android
.\gradlew.bat :app:assembleDebug
```

The APK is at `android/app/build/outputs/apk/debug/app-debug.apk` relative to `android-app`.
