# SyTUI support and stability

SyTUI is a public alpha (`0.1.0-alpha`). The `0.x` API can change between releases: pin an exact
version. A passing test does not make a terminal or platform a release commitment.

`@synthryn/sytui` is the supported package. Import its root (and `@synthryn/sytui/testing` in tests);
internal paths and repository `dist` directories are not part of the contract.

## Runtimes and platforms

- Node.js `>=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27`. 22.22.1 is the minimum because its
  `Intl.Segmenter` carries the Unicode 17 data the text rules need.
- Bun `>=1.3 <2`, through the same Node-API addon.
- Rendering needs the native addon. Release packages target macOS and glibc Linux (arm64 and x64),
  musl Linux (x64) and Windows (x64). No consumer needs a Go, Wasm or accessibility library.
- React 19.3 or newer, with `jsxImportSource: "@synthryn/sytui"`.

What has been run on each platform and terminal is in [Platforms](../platforms.md).

## Terminal routes

The route is chosen from evidence. `$TERM` or an emulator name never proves that an optional control
sequence is safe.

| Route                        | Behaviour                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Direct POSIX TTY             | Raw mode; alternate screen, bracketed paste, cursor and mouse when the route permits them.                                            |
| Windows console              | Raw mode, alternate screen, mouse and bracketed paste on cells. A killed process leaves them as they were set.                        |
| Pipe, redirected, non-TTY    | Plain, control-free output. No raw or interactive modes.                                                                              |
| `TERM=dumb`                  | Plain output.                                                                                                                         |
| `tmux`, `zellij`, `screen`   | Conservative: optional mouse and bracketed paste stay off unless evidence enables them. Test your multiplexer before relying on them. |
| SSH                          | Same conservative defaults; stale bytes are quarantined.                                                                              |
| Unrecognized `TERM` name     | Treated as xterm-compatible: draws cells.                                                                                             |
| `TERM=unknown`, bad evidence | Plain output (also without raw mode).                                                                                                 |

[Platforms](../platforms.md) lists the emulators that have been run; others are untested. SyTUI does not promise emulator-specific graphics or every OSC feature; keyboard protocol
features are capability-gated and fall back to classic input.

## Lifecycle and errors

- `run` owns `SIGINT` and `SIGTERM` for its duration and consumes raw Ctrl+C. An app that keeps its
  own signals sets `advanced.interrupts: { signalPolicy: "caller" }`; add `enabled: false` to
  handle Ctrl+C itself.
- An error that ends the app (render, effect, element bounds, uncaught error or unhandled
  rejection) restores the terminal, prints the reason and sets exit status 1. A caller of
  `waitUntilExit()` gets a render, effect or element error as a rejection and reports it itself; an
  uncaught error or unhandled rejection is raised again instead. `enabled: false` does not change this;
  `interrupts.failures: false` or `signalPolicy: "caller"` leaves uncaught errors to the caller.
- An error thrown in an event handler is logged and passed to `run`'s `onError`; the app keeps
  running. `strictHandlers: true` lets it end the app. `<ErrorBoundary>` keeps a render or effect
  error to its subtree.
- One app per terminal: a second `run()` on the same output throws until the first has exited.
- `process.exit()` in a running app restores the terminal. The app cannot handle `SIGKILL` itself. On
  Linux and macOS a helper process restores the terminal; where that is not enough, run `reset`.
  On Windows nothing restores the console: see [Platforms](../platforms.md#the-windows-console).
- One application owns one terminal. Do not nest raw-mode or alternate-screen owners.
- Every exit path shares one close operation that restores modes in reverse order and reports
  failures.
- Errors are typed. Host errors carry `code`, `expected`, `received` and `remedy`; a failure during
  cleanup is kept with the original in an `AggregateError`.
- SyTUI needs no credentials, network access or install script. The files it writes are listed in the
  [threat model](../threat-model.md#files-sytui-writes).

## Compatibility

Every export of an entry point has a release level. It is stated in the entry file, in the API
report beside each entry point, and on an export that differs from its entry point in that
export's doc comment and beside its name in the report.

- `@public` (the root, `jsx-runtime`, `jsx-dev-runtime`, `testing`): covered by the rules below. A
  removal or an incompatible change is listed under Breaking in the changelog, with how to move.
- `@beta` (`testing/pixels`, `bundler`, `lint`, `starter`): may change or go in any release,
  without a `@deprecated` release first. The changelog still names the change.

- The public API is what an entry point of the package exports, listed in
  [Public names](exports.md). Anything else, including a path into `dist`, may change at any time.
- The types behind those names are kept in `packages/sytui/api-report.txt`. `pnpm run api:check`, a
  part of every check tier, fails when a build differs from it, so no signature changes unseen, and
  when an entry point states no release level.
- The components follow the names and props of React Aria Components 1.23.0. Their behaviour is
  compared with traces recorded from that version, and their state comes from `react-stately` 3.51.0.
  A newer React Aria version is taken up in a release that says so here; not every component or prop
  of it exists (see [Public names](exports.md)).
- A public name or prop that is going to be removed is marked `@deprecated`, with its replacement, in
  a release before the one that removes it. While the package is alpha a change may skip that step;
  the changelog then lists it under Breaking with how to move.
- The core contract is `sytui.core:0.16`, versioned independently of the package. Branch migration
  logic on its `major.minor`, never on a package patch number.
- Every package of a release has the same version and pins the others exactly.
- Unknown critical features are refused with a remedy; unknown optional capabilities are never
  treated as enabled.
- Breaking changes come with a migration note.
- Channels: `latest` for releases, `next` for nightly builds.

## Known gaps

- No stable version line.
- No complete macOS and Linux matrix across PTYs, multiplexers and SSH.
- The [performance counts](../performance.md) fail the medium check tier; the time budgets are not a
  release gate.
