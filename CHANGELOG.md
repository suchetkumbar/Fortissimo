# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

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
