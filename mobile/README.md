# Roleplay Hub mobile app

This Capacitor wrapper packages the main page, Character Card Workshop, and novel editor into an Android or iOS app.

## Requirements

- Node.js 22 or later
- Android Studio and Android SDK for Android builds
- macOS and Xcode for iOS builds

## Prepare a native project

```sh
npm ci
npm run android
```

This generates the Android project in `mobile/android` and syncs the web app into it. Open that folder in Android Studio to run it on a device or emulator.

On macOS, `npm run ios` generates and syncs the iOS project in `mobile/ios`.

## Build a debug APK

With Java and Android SDK configured:

```sh
npm run apk
```

The APK is created at `mobile/android/app/build/outputs/apk/debug/app-debug.apk`.

The `build` script copies the site pages and local JavaScript/CSS dependencies into the Capacitor web directory. Online fonts, model APIs, cloud backup, and web search still require a network connection. Application data stays on the device.

GitHub Actions also builds a debug APK when this branch is pushed. Download it from the `roleplay-hub-android-debug` artifact on the workflow run. Artifacts are retained for 14 days.
