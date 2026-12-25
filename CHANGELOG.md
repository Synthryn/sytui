# Changelog

All notable changes to SyTUI are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- `ErrorBoundary` component, and the `run` options `onError`, `strictHandlers` and
  `advanced.interrupts.failures`.
- Reopening an unchanged overlay on a Kitty-graphics terminal places the images it already
  holds instead of uploading them again.

### Changed

- An app ended by an error now prints why and exits with status 1. An app that relied on ignoring
  such failures now sees them.
- `advanced.interrupts.enabled: false` no longer turns off the handling of uncaught errors.
- An error in an event handler no longer ends the app.
- A second `run()` on a terminal that already has an app throws.
- On the alternate screen, stdout writes are now held and printed after the app leaves it. An app
  that writes its own escape codes needs `advanced.externalOutputMode: "passthrough"`.

### Fixed

- `process.exit()`, or an app that ends at once, leaves the terminal usable: modes are reset and
  start-up replies no longer appear at the prompt.
- Windows: the console modes and code page come back after a closed window and a blocked
  write at exit; closing the window runs the app's shutdown; a failed start no longer
  mentions terminfo; logs go under `%LOCALAPPDATA%`; old picture files are removed; cache files
  inside `%LOCALAPPDATA%` are used.
- With mouse capture off, the wheel scrolls on the alternate screen.
- `console.log`, warnings and crash reports no longer paint over the page or vanish with it. After a
  crash or a kill the terminal is restored and what went to stderr is printed, when stderr goes to
  the terminal; held `console.log` output is lost then.

## [0.1.0-alpha.1](https://github.com/Synthryn/sytui/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyTUI is a terminal UI library: React components styled with Tailwind v4 classes, rendered by a Rust
engine. It is published as `@synthryn/sytui`, with prebuilt binaries for macOS (Apple silicon and
Intel) and glibc Linux (x64 and arm64). APIs can change between alpha releases. See the
[documentation](https://synthryn.com/sytui/docs/).
