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

## Layout

- `app/build.gradle.kts`: the app, and `TrunkBuild`, the task that builds web-rust into each variant's assets.
- `app/src/main/kotlin/com/nrayamajhee/studio/`: `MainActivity.kt` (the WebView, its insets, links, Back, theme and permissions), `DistHandler.kt` (serving the build) and `Downloads.kt` (saving files).
- `app/src/main/res/`: the launcher icon, web-rust's favicon drawn as a vector, and the theme in light and dark.
