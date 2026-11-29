# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Direction: the primary client is now a native Android app (Kotlin + Oboe) for the host and guests; the web client
  becomes a no-install guest fallback (iPhones best effort).

### Fixed

- The host listed a speaker that had the song but made no sound as "In sync"; it now says "Not playing" in red.
- Web guest: an output timestamp claiming a frame was heard far in the past (more than a second from now) is no longer
  trusted; the player falls back to paired clock samples instead of scheduling against it.
- Android: creating a party failed with "the server returned 400": the app sent an empty body labelled as JSON. It
  now sends `{}`.
- Android 17: the app could not reach the party server on the Wi-Fi (Android blocks local-network access unless the
  app holds the new `ACCESS_LOCAL_NETWORK` permission). The app now declares it and asks for it, with notifications,
  before creating or joining a party, and carries on with the tap once the person answers.
- Connection errors now say what to do (install the dev certificate, start `pnpm dev`, same Wi-Fi, allow nearby
  devices) instead of showing the raw network error.
- The join screen finds the link inside shared text, and says when a pasted address is the server's rather than a
  party link (it used to claim the link must start with https:// even when it did).

### Added

- Music-first look for the Android app and the web guest page: warm walnut-black with cream type and amber, serif
  song titles, and a speaker cone that pulses once a second on the shared clock with every speaker in the room as a
  dot on its rim. The party screen leads with what's playing and on how many speakers; the numbers moved into
  "Sync details". The host sees each speaker's state in plain words ("In sync", "Getting the song…", "Not playing",
  "Interrupted by a call or another app"), an invite card with a QR code and a copy button, and the songs with how
  many speakers have each one ready. The device-check screens group their results into panels with status lamps.
- Web guest: the page says whether this device is actually playing ("This device is playing", "Starting…",
  "Getting the song…", "Syncing the clock…", "Not playing on this device").
- Project README, MIT license and changelog.
- pnpm workspace with `core`, `server`, `web` and `sim` packages; strict TypeScript 6 configs; `core` type-checks
  without DOM or Node types.
- ESLint (type-aware, package boundaries and sans-IO rules for `core`), Prettier, Vitest with fast-check and coverage,
  Playwright on Chromium and WebKit, GitHub Actions CI.
- `clamp` in `core` (first property-tested utility); web shell placeholder; simulator CLI stub.
- `pnpm cert`: local dev CA + server certificate for localhost and every LAN address; the public CA
  certificate is downloadable at `/api/dev/ca.crt` for installing on phones.
- Fastify HTTPS server with `/api/health`, cross-origin isolation and security headers on every response,
  production static serving with SPA fallback and cache headers.
- `pnpm dev`: server and Vite web app over HTTPS on the LAN with shared headers and an `/api` + `/ws` proxy.
- Device check page (`/check`): browser capabilities, audio clock and latency, AudioWorklet, microphone
  processing flags, wake lock, timer resolution, and a copyable JSON report.
- README section on testing with phones (warning, trusted dev CA, Cloudflare tunnel).
- `core`: seeded RNG (xoshiro128**, checked against the reference vector) with label-based forks; descriptive
  statistics; WAV encode/decode (16-bit, 24-bit, float, extensible); Tukey window; click track, log sweep and chirp
  generators.
- `sim`: clock and audio-clock models, TCP-style network links with LAN and internet profiles, a discrete-event
  loop, scenario evaluation with thresholds, `pnpm sim` / `pnpm sim:ci` with JSON reports, and the
  `network-sanity` scenario.
- `pnpm fixtures`: deterministic test audio plus a manifest of parameters and hashes.
- `core/protocol`: zod schemas for every protocol v1 message, strict parsing with error codes and a frame cap.
- `core/time`: branded clock domains and `LinearMap` conversions, property-tested to round-trip.
- `core/clock`: NTP sample math, a clock-sync estimator (low-RTT robust fit for the offset, one-way delay envelopes for
  drift, clock-jump detection) and the ping cadence policy.
- `sim`: a virtual sync client running the real core code, and the `clock-lan`, `clock-internet` and
  `clock-asymmetry` scenarios.
- Server: room registry (128-bit tokens, 5-character codes, idle/lifetime expiry), rate-limited room API, and the
  WebSocket gateway (validated messages, host auth, resume, device params, throttled room state, flood and size limits).
- `@fortissimo/server/testing`: a protocol test client running the real clock sync, used as the host in tests.
- Web guest fallback: `/r/<token>` join screen, browser sync client, plain status text and a debug overlay.
- Android project (`android/`): Gradle 9.9.2 / AGP 9.5.3 / Kotlin 2.4.21; `core` (pure Kotlin, JUnit 6),
  `engine` (C++ on Oboe with a JNI facade, test tone, route-change recovery) and `app` (Compose shell, device check with
  a test tone); ktlint, Android Lint, Robolectric UI tests, host-side C++ tests, and an Android CI job uploading the APK.
- Android device check: output stream facts, route, latency estimate and AAudio timestamp assessment; unprocessed
  microphone probe (peak level only, nothing recorded); monotonic-clock-in-sleep probe; copy/share JSON report.
- `pnpm vectors`: committed golden vectors from the TS core, with a freshness test.
- Kotlin ports in `android/core`: protocol v1 (strict parsing with the same error codes), linear maps, NTP math,
  ping scheduler, lower-envelope slope and the clock-sync estimator, all replaying the golden vectors.
- Android hosting and joining: create a room from a server address, QR code and live device list for the host;
  join from a link or the `fortissimo://join` deep link; Kotlin `SyncClient` over OkHttp in a foreground service with
  wake and Wi-Fi low-latency locks; sync details overlay. Web join page: "Open in the Fortissimo app" on Android.
- Server: `FORTISSIMO_TRUST_PROXY` for per-client rate limits behind a tunnel.
- Tracks: the host adds music from the Android app (system file picker); the server transcodes it with ffmpeg to
  48 kHz 16-bit FLAC and WAV, names it by the SHA-256 of its PCM, and tells every device to prepare it. Files are
  served with Range support and deleted when the room closes.
- Every device (Android app and web) downloads the track, checks its hash, decodes it (MediaCodec / Web Audio) and
  measures where its decoder put the start against a reference excerpt (decode-alignment check), then reports ready.
  The host sees how many devices have each track ready.
- Core: FFT, cross-correlation with sub-sample peaks, and the decode-alignment check, with Kotlin ports (FFT,
  alignment, WAV reader) checked against golden vectors.
- Playback: the host plays, pauses, skips or picks a track in the app; every device starts it at the same moment on
  the shared timeline (late joiners part-way in) and keeps it there with an inaudible rate trim (±0.05 %) or a
  crossfaded re-seek. The next track starts gaplessly. Android plays through a native player on Oboe (memory-mapped
  PCM, sample-exact scheduling); browsers through Web Audio.
- Simulator: `playback-drift` scenario (10-minute track, ±80 ppm audio clocks) in `sim:ci`.
- Host controls in the app: a position bar to seek, per-device volume and mute, and device health with each device's
  position error, audio state and screen state.
- Resilience: both clients reconnect by themselves after a dropped connection (backoff, same device, music keeps
  playing meanwhile) and drop a connection that has gone silent. Android reconnects at once when Wi-Fi changes, and
  goes quiet (but stays in step) during calls or when another app plays sound, with "Play here" to take the sound
  back. Browsers keep the screen on, and restart cleanly after the browser paused audio ("Resume audio").
- Sync-test mode: the host's "Sync test" button makes every device play a 10-minute click track.
- `pnpm analyze:clicks <recording>`: measures how far apart two phones' clicks are in a recording of the sync test
  (any audio format via ffmpeg) and says pass or fail against the 5 ms limit.
- Protocol: the host sees each device's volume and mute; readiness is tracked per track.
