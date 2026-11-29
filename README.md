# Fortissimo

Turn every phone, laptop, tablet and Bluetooth speaker in a room into one self-calibrating sound system.

Guests join from the Android app, or open a link in any browser and tap **Join**, and their device becomes a speaker. Network clock sync lines devices up to about a
millisecond; the host's microphone then measures what each device really does (Bluetooth delay included) and corrects
it. Later phases split the music by what each speaker can play, map the room acoustically, and survive the host leaving.

> **Status:** Phase 0 (foundations) built; Phase 1 (core sync) in progress. The primary client is a native Android
> app (Kotlin + Oboe, coming next); the web client is a no-install fallback for guests.

## Prerequisites

| Tool                | Version           | Notes                                                                                                                                                                                                     |
| ------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js             | 24 LTS or newer   | `.nvmrc` pins the major version                                                                                                                                                                           |
| pnpm                | 12.23.0           | via Corepack: `corepack enable pnpm` (if the Node folder isn't writable: `corepack enable pnpm --install-directory <a folder on PATH>`)                                                                   |
| ffmpeg + ffprobe    | any recent        | needed for track uploads and their tests (skipped without it); on PATH, or set `FORTISSIMO_FFMPEG` / `FORTISSIMO_FFPROBE`; e.g. `winget install Gyan.FFmpeg`, `brew install ffmpeg`, `apt install ffmpeg` |
| Playwright browsers | from the lockfile | `pnpm exec playwright install chromium webkit`                                                                                                                                                            |
| JDK                 | 17 or newer       | for the Android build (Android Studio bundles one)                                                                                                                                                        |
| Android Studio      | current           | SDK Platform 37, Build-Tools, Platform-Tools, Command-line Tools, NDK (side by side) and CMake from the SDK Manager                                                                                       |

## Setup

```sh
pnpm i
pnpm exec playwright install chromium webkit
pnpm cert          # dev TLS certificate (also done by pnpm dev)
pnpm lint && pnpm typecheck && pnpm test && pnpm e2e
pnpm dev           # HTTPS server + web app on the LAN
```

## Commands

| Command                      | What it does                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm lint`                  | ESLint (type-aware, package boundaries enforced), zero warnings                            |
| `pnpm format`                | Prettier write (`pnpm format:check` to verify only)                                        |
| `pnpm typecheck`             | `tsc` for the root configs and every package                                               |
| `pnpm test`                  | Vitest across all packages (`test:watch`, `test:coverage`)                                 |
| `pnpm dev`                   | Server (:8443) and web app (:5173) over HTTPS on the LAN, with live reload                 |
| `pnpm cert`                  | Issue the dev TLS certificate (`--if-missing`, `--new-ca`)                                 |
| `pnpm e2e`                   | Playwright on Chromium and WebKit; starts both servers (needs `pnpm cert` once)            |
| `pnpm sim list`              | List simulator scenarios                                                                   |
| `pnpm sim <name>`            | Run a scenario (`--seeds N`, `--seed S`): prints a table, writes `sim-reports/<name>.json` |
| `pnpm sim:ci`                | Run all simulator threshold checks used in CI                                              |
| `pnpm fixtures`              | Generate test audio into `fixtures/generated/` (see `fixtures/README.md`)                  |
| `pnpm analyze:clicks <file>` | Measure the gap between two phones in a recording of the sync test (pass ≤ 5 ms)           |
| `pnpm android:check`         | Android: ktlint, Android Lint and unit tests (`android:test`, `android:build` for the APK) |

Instrumented Android tests (the platform FLAC decoder, the native player) need a running emulator or a connected
phone: `cd android && ./gradlew :app:connectedDebugAndroidTest`.

Host-side C++ tests for the audio engine (resampler, scheduling) build with any C++20 compiler:
`cmake -S android/engine/src/test/cpp -B build/native-tests -G Ninja && cmake --build build/native-tests && ctest --test-dir build/native-tests`.
On Windows run it from a "Developer Command Prompt" (Visual Studio Build Tools); the Android SDK's
`cmake/<version>/bin` has CMake and Ninja.

Server settings (environment variables): `FORTISSIMO_DATA_DIR` (uploads; default `.data/`, emptied at every start),
`FORTISSIMO_MAX_UPLOAD_MB` (default 300), `FORTISSIMO_FFMPEG` / `FORTISSIMO_FFPROBE`, `FORTISSIMO_TRUST_PROXY`.

## Android app

The Android app lives in `android/` (Gradle; modules `core` and `app`, plus the C++ `engine` later).

1. Open `android/` in Android Studio, or create `android/local.properties` with `sdk.dir=<path to your Android SDK>`.
2. `pnpm android:check` runs ktlint, Android Lint and the unit tests (JVM, with Robolectric for UI tests).
3. On the phone: enable **Developer options → USB debugging**, connect it, then
   `pnpm android:build` and `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`
   (or press Run in Android Studio).

The first build downloads Gradle (checked against a pinned SHA-256) and several hundred MB of dependencies.

## Testing on phones

Microphones, AudioWorklet and Wake Lock only work over HTTPS, so phones on the LAN need a certificate.

1. `pnpm dev` creates a dev certificate on first run (`pnpm cert` regenerates it, e.g. after your LAN
   address changes) and prints a **Network** URL such as `https://192.168.1.23:5173`.
   On Windows, allow Node.js through the firewall on private networks when asked.
2. Open that URL on a phone on the same Wi-Fi, then pick one of the following.

**A. Accept the warning (quickest).** Tap through the browser's certificate warning. Fine for a quick
look; some browsers are stricter with WebSockets on untrusted certificates.

**B. Trust the dev CA once (recommended for real testing).** `pnpm cert` makes a small local CA in `.certs/`
and signs the server certificate with it. Download the CA certificate on the phone from
`https://<LAN IP>:5173/api/dev/ca.crt` (accept the warning one last time), then:

- **iOS:** Settings → General → VPN & Device Management → install the profile; then Settings → General →
  About → Certificate Trust Settings → turn on full trust for "Fortissimo Dev CA".
- **Android:** Settings → Security → Encryption & credentials → Install a certificate → CA certificate.
  (Menu names vary by vendor.)

New server certificates are signed by the same CA, so the phone keeps trusting them. Use `pnpm cert --new-ca`
to start over.

> **Keep `.certs/ca.key` private.** Anyone holding it could impersonate any website to a device that trusts
> this CA. Remove the CA from your phones when you're done testing (same settings screens).

**C. Cloudflare quick tunnel (no certificate setup).** With
[`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
installed:

```sh
cloudflared tunnel --url https://localhost:5173 --no-tls-verify
```

It prints a `https://….trycloudflare.com` URL with a trusted certificate. Traffic then goes through the
internet, so clock sync is coarser (internet profile) and downloads are limited by your upload speed.
Fine for checks; use A or B for sync testing.

The Android app needs path B: it can't click through certificate warnings. Paths A and C are for browsers.

On Android 17 the app also asks to find and connect to **nearby devices** the first time you host or join: allow
it, or Android blocks the app from reaching the laptop on your Wi-Fi.

Then open **Check this device** on the phone, run the audio, microphone and wake-lock checks, and use
**Copy report** to share the results.

## Repository layout

```
packages/core     pure TypeScript algorithms shared by everything (no DOM, no Node APIs)
packages/server   Fastify + ws: rooms, clock authority, track ingest
packages/web      Vite + React: host and guest UI, audio engine, sync client
packages/sim      headless simulator and CLI running the real core algorithms
e2e/              Playwright tests
fixtures/         generated test audio (output is gitignored) and CC0 clips with provenance
```

## Privacy

No accounts, no analytics, no third-party requests. Uploaded audio is deleted when the room closes. Raw microphone audio
never leaves the device that recorded it; only timings, levels and confidence scores are sent.

## License

[MIT](LICENSE)
