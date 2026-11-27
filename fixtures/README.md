# Fixtures

Test audio is **generated, not stored**: `pnpm fixtures` writes it to `fixtures/generated/` (gitignored)
together with `manifest.json`, which lists each file's parameters, size and SHA-256. Generation is
deterministic, so the hashes are identical on every machine.

| File                           | What it is                                                    |
| ------------------------------ | ------------------------------------------------------------- |
| `click-track-10s-48k.wav`      | 1 ms clicks every 500 ms, 10 s, for automated tests           |
| `click-track-10s-44k1.wav`     | the same at 44.1 kHz, for resampling and decode tests         |
| `click-track-10min-48k.wav`    | 10 minutes of clicks for the manual sync test                 |
| `log-sweep-20-20k-10s-48k.wav` | exponential sine sweep 20 Hz–20 kHz, for speaker profiling    |
| `chirp-1500-7000-60ms-48k.wav` | the default 60 ms calibration chirp (1.5–7 kHz, Tukey window) |

The generators live in `packages/core/src/dsp/signals.ts`; the catalog is
`packages/sim/src/fixtures/catalog.ts`.

Any real recording added later must be CC0 or similarly licensed and must come with a provenance
note (source URL, licence, author, date) next to it. No copyrighted audio in this repository.
