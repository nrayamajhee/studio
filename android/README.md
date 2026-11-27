# android

The Device on Android: an app that is one WebView over the whole window, running [web-rust](../web-rust/README.md). Gradle builds web-rust with Trunk and puts the build in the APK, so the app works offline, and the WebView serves it from `https://appassets.androidplatform.net`. That origin is secure, which the sound engine's AudioWorklet needs.

It's the same app as the site, with its routes, docs, Rust docs and `localStorage`. The WebView serves the build as `nginx.conf` does. A folder gets its `index.html`, and a path that isn't a file gets the page, except under `public/` and `rust-doc/` (`DistHandler.kt`). Wasm is served as `application/wasm`, which Android's own MIME table doesn't know. Around the page:

- **Bars**: the page sits between the status and navigation bars (and above the keyboard). They take the page's background and follow the Device's light/dark switch, not just the system's.
- **Saving**: a tape saved as FLAC or MIDI goes to `Downloads/Studio`. web-rust hands the file to the browser as a link to a blob, which a WebView can't download, so a script the app adds to the page (`res/raw/bridge.js`) sends the file's bytes to the app instead.
- **Links**: links to the app's own pages open in place, and Back goes back through them. Links to anywhere else open in the browser.
- **Size**: the system font scale is ignored (the Device has a fixed native size), and rotating or switching dark mode keeps the page and what's playing.
- **MIDI**: if the WebView offers Web MIDI and the page asks for it, the app grants it.

## Setup

- web-rust's own setup (`rustup target add wasm32-unknown-unknown`, `cargo install trunk --locked`). Gradle looks for `trunk` in `$CARGO_HOME/bin` (`~/.cargo/bin`) first, since Android Studio starts it without the shell's `PATH`.
- The Android SDK with platform 36, and a JDK 17 or newer to run Gradle. Android Studio has both, and its JDK works from a terminal too: `export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"`.
- `local.properties` (not checked in) gives the SDK's path: `sdk.dir=/Users/<you>/Library/Android/sdk`. Android Studio writes it on first open.

## Build

```bash
cd android
./gradlew installDebug   # or assembleDebug, assembleRelease
```

Before packaging, `buildWebRust<Variant>` runs `trunk build --release` into `app/build/generated/`. It doesn't touch `web-rust/dist`, so it never picks up whatever `trunk serve` last wrote there. Its inputs are what `Trunk.toml` watches, so Gradle skips it when none of them changed. The APK is in `app/build/outputs/apk/`. Open the `android` folder in Android Studio to run it from there.

## Development

To work on web-rust against a running `trunk serve` instead of rebuilding the APK:

```bash
cd web-rust && trunk serve                     # on 8080
adb reverse tcp:8080 tcp:8080                  # the device's localhost:8080 is the Mac's
cd android && ./gradlew installDebug -PstudioUrl=http://localhost:8080
```

With `studioUrl` set, Gradle skips the Trunk build and the app opens that URL. `localhost` counts as a secure origin, so the worklet still runs. Plain HTTP is allowed only to `localhost` and `127.0.0.1` (`res/xml/network_security_config.xml`). Debug builds can be inspected from Chrome at `chrome://inspect`.

## Release

The **Android release** workflow (`.github/workflows/android-release.yml`) runs by hand: Actions → Android release → Run workflow. It builds the release AAB, signed with the Play upload key, and puts it on the run's page as `studio-<version>.aab`. The version name is the one typed in, or the UTC time (`2026.11.27.1405`). The version code is the run's number, since Play takes each code once and only above the last. Pick a track and the workflow uploads the AAB to Google Play as well: `internal` (internal testing), `alpha` (closed testing) or `beta` (open testing). Production isn't offered. Promote a tested release to it in Play Console.

### Upload key

Play App Signing keeps the key that signs what users install. Builds are signed with an upload key, which Play checks they come from. Make it once, and keep it and its password somewhere safe:

```bash
keytool -genkeypair -v -keystore upload.keystore -alias upload -keyalg RSA -keysize 2048 -validity 10000
base64 -i upload.keystore | gh secret set KEYSTORE_BASE64
gh secret set KEY_STORE_PASSWORD
gh secret set KEY_ALIAS --body upload
gh secret set KEY_PASSWORD   # the same password: keytool's keystores use the store's for the key
```

Keystores (`*.keystore`, `*.jks`) are git-ignored. Each run's summary shows the key's SHA-256, to check against the upload key certificate in Play Console (Test and release → App integrity).

### Uploading to Google Play

- **The first upload is by hand.** Play knows the app only once an AAB is uploaded in Play Console, and its API can't roll out a release while the app is a draft. Create the app, run the workflow with `none`, upload its AAB to internal testing and roll it out.
- **A service account** uploads the rest. In Google Cloud, enable the Google Play Android Developer API, then make a service account and a JSON key for it. In Play Console → Users and permissions, invite its email with permission to release Studio to testing tracks. Then `cat key.json | gh secret set PLAY_SERVICE_ACCOUNT_JSON`.

## Layout

- `app/build.gradle.kts`: the app, and `TrunkBuild`, the task that builds web-rust into each variant's assets.
- `app/src/main/kotlin/com/nrayamajhee/studio/`: `MainActivity.kt` (the WebView, its insets, links, Back, theme and permissions), `DistHandler.kt` (serving the build) and `Downloads.kt` (saving files).
- `app/src/main/res/`: the launcher icon, web-rust's favicon drawn as a vector, and the theme in light and dark.
