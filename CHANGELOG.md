# Changelog

All notable changes to SyTUI are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- `ErrorBoundary` component, and the `run` options `onError`, `strictHandlers` and
  `advanced.interrupts.failures`.
- `cn` and `variants`: join classes so that a later one replaces an earlier one that sets the same
  thing.

### Changed

- An app ended by an error now prints why and exits with status 1. An app that relied on ignoring
  such failures now sees them.
- `advanced.interrupts.enabled: false` no longer turns off the handling of uncaught errors.
- An error in an event handler no longer ends the app.
- A second `run()` on a terminal that already has an app throws.

### Fixed

- `process.exit()`, or an app that ends at once, leaves the terminal usable: modes are reset and
  start-up replies no longer appear at the prompt.
- With mouse capture off, the wheel scrolls on the alternate screen.
- A session that falls back to cells now tells the app: the renderer reads `cell`, and the images
  capability reads `unsupported` once the proof has settled.

## [0.1.0-alpha.1](https://github.com/Synthryn/sytui/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyTUI is a terminal UI library: React components styled with Tailwind v4 classes, rendered by a Rust
engine. It is published as `@synthryn/sytui`, with prebuilt binaries for macOS (Apple silicon and
Intel) and glibc Linux (x64 and arm64). APIs can change between alpha releases. See the
[documentation](https://synthryn.com/sytui/docs/).
