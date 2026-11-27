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
