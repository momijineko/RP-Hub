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

To build a debug APK in GitHub Actions, run **Build Android app** with `release_tag` empty. Download the `roleplay-hub-android-debug` artifact within 14 days.

## Install or publish a signed APK

Download `RP-Hub-momijineko-vX.Y.Z.apk` from the fork's GitHub Releases. Newer releases use the same signing certificate so they can update a previous release in place. If you installed a debug build, back up your data before uninstalling it to switch to the release signature.

PRs merged into `develop` publish signed `-dev` pre-releases. Promoting `develop` to `main` publishes the matching stable APK with a higher Android version code. Both use the same package and signing certificate, so installing a development APK updates the existing app in place. The workflow uses `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD`. Keep the original signing key for future updates.

To supply a missing APK for an existing release, run **Build Android app** from a branch with the signing workflow. Set `release_tag` to the exact release tag, such as `momijineko-v0.1.0`. The workflow builds the tagged app and stores the signed APK in `android-<release_tag>` for 14 days. Download and extract the artifact, compare its SHA-256 with the workflow log, then upload the APK to the matching release.
