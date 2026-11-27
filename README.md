# Fortissimo

Turn every phone, laptop, tablet and Bluetooth speaker in a room into one self-calibrating sound system.

Guests open a link, tap **Join**, and their device becomes a speaker. Network clock sync lines devices up to about a
millisecond; the host's microphone then measures what each device really does (Bluetooth delay included) and corrects
it. Later phases split the music by what each speaker can play, map the room acoustically, and survive the host leaving.

> **Status:** Phase 0 (foundations), in progress.

## Prerequisites

| Tool                | Version           | Notes                                                                                                                                   |
| ------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js             | 24 LTS or newer   | `.nvmrc` pins the major version                                                                                                         |
| pnpm                | 12.23.0           | via Corepack: `corepack enable pnpm` (if the Node folder isn't writable: `corepack enable pnpm --install-directory <a folder on PATH>`) |
| ffmpeg + ffprobe    | any recent        | needed for track ingest (from milestone M6); e.g. `winget install Gyan.FFmpeg`, `brew install ffmpeg`, `apt install ffmpeg`             |
| Playwright browsers | from the lockfile | `pnpm exec playwright install chromium webkit`                                                                                          |

## Setup

```sh
pnpm i
pnpm exec playwright install chromium webkit
pnpm lint && pnpm typecheck && pnpm test && pnpm e2e
```

## Commands

| Command                             | What it does                                                        |
| ----------------------------------- | ------------------------------------------------------------------- |
| `pnpm lint`                         | ESLint (type-aware, package boundaries enforced), zero warnings     |
| `pnpm format`                       | Prettier write (`pnpm format:check` to verify only)                 |
| `pnpm typecheck`                    | `tsc` for the root configs and every package                        |
| `pnpm test`                         | Vitest across all packages (`test:watch`, `test:coverage`)          |
| `pnpm e2e`                          | Playwright on Chromium and WebKit; starts the web dev server        |
| `pnpm sim <name>`                   | Run a simulator scenario (scenarios arrive in M3)                   |
| `pnpm sim:ci`                       | Run all simulator threshold checks used in CI                       |
| `pnpm --filter @fortissimo/web dev` | Web dev server (HTTPS and `pnpm dev` for server + web arrive in M2) |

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
