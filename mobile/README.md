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

## Android Colab image generation

In the Android app, open **设置 → 生图设置 → 高级选项 · Colab**. Choose a Google account with available Colab compute units. Checking the account and opening the GPU picker do not allocate a runtime. The native confirmation shows the account, balance and eligible GPUs. Automatic mode tries L4, A100, other eligible GPUs in the order returned by Colab, then T4. A manual choice allows only that GPU. Standard memory is preferred where available. The picker labels high-memory configurations explicitly. Eligibility does not guarantee capacity.

After confirmation, Colab downloads the pinned Animagine XL 4.0 files (about 6.94 GB), verifies all 18 SHA-256 digests and loads the model. The phone receives the resulting PNG. The same runtime handles subsequent requests in order. There is no Drive access, public tunnel or RP-Hub inference server. Model weights stay on the runtime. The app sends the prompt, negative prompt, dimensions and seed to Colab. Online prompt rewriting and refinement are skipped for Colab requests.

The initial default remains online. Changing the device's default affects new chat images and workshop avatars. The manual generator and chat redraw dialog can override that choice once. Connecting an account does not change the default. The online configuration and the GPU release button remain accessible when switching modes. Web and iOS builds use existing online providers.

**Compute units are charged while a GPU is running, including idle time.** Use **停止并释放** in settings or the notification to end the session and discard outstanding requests. The app also requests release after 10 minutes idle or 40 minutes total. A runtime-side timer provides best-effort cleanup after loss of connectivity. If release is unconfirmed, use **用原账号重试释放** before starting another session. Verify remaining sessions at [Colab](https://colab.research.google.com/) before clearing app data or uninstalling. After a process restart the app can only reconcile its own pending runtime with the same account. It never adopts another notebook.

After a successful account check, the app encrypts the email and account digest with an Android Keystore key in private non-backed-up storage. On launch, Play services can restore an existing grant without a prompt. This never allocates a GPU. Use **切换账号** to choose a different account. After release, **忘记账号** deletes the local hint. To revoke Google's consent, remove the app from [Google Account connections](https://myaccount.google.com/connections).

### Maintainer setup and verification

See the [Chinese OAuth and public distribution guide](COLAB-OAUTH.md) for the console steps, scope justifications and data handling.

- Enable the Colab API in the application's Google Cloud project. Register an Android OAuth client for the APK's application ID and signing certificate SHA-1. The distributed application ID is `com.momijineko.rphub`. Debug and release certificates require separate registrations. Configure the consent audience and any required Google verification for public use.
- Register the **public certificate fingerprint** only. Keep the signing keystore and password in the release workflow. Publishing an APK on GitHub and changing the OAuth audience in Google Auth Platform are independent operations. Both release channels use one Android identity. Use a separate Android identity and project for development testing, as required by [Google OAuth policies](https://developers.google.com/identity/protocols/oauth2/policies).
- For an external project in [Testing](https://support.google.com/cloud/answer/15549945), add only the intended testers. With the Colab scope, test grants expire after seven days. Before opening access to the public, review the project-wide audience, verified domain, support address, privacy policy, scopes, API quotas and Google verification requirements. Publishing the consent screen does not complete verification.
- [Google Play services authorization](https://developer.android.com/identity/authorization) requests OpenID, email and the Colab scope for creating, using and deleting runtimes. There is no project ID or client secret to enter in RP-Hub. The balance check uses the Colab usage endpoint also used by the official CLI. It is separate from the public subscription API and may change. A failed balance check prevents allocation.
- Only the native plugin holds a Google grant, in memory. The private, non-backed-up cleanup file contains a random runtime name, operation metadata, requested GPU and an account digest. The client never accepts arbitrary code, model URLs or runtime IDs from the WebView.
- Run `node --test scripts/colab-image.test.mjs scripts/image-integration.test.mjs` and `python3 -B mobile/plugins/rphub-colab/tests/test_stages.py` from the repository root. After syncing Android, run `./gradlew :rphub-colab:testDebugUnitTest :rphub-colab:lintDebug` inside `mobile/android`. These tests do not spend compute units.
- For release acceptance use the registered, signed APK with Google Play services and an account without Cloud project roles. Check that cancelling before confirmation allocates nothing. After explicitly accepting usage, generate two images, save the PNG, switch back to online and confirm release. Verify a second account cannot delete the first account's pending session.
