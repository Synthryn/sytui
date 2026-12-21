# SyTUI support and stability

This document is the current support boundary for SyTUI. It is deliberately more conservative
than the implementation: a green unit test does not by itself make a terminal, adapter or package
a release commitment.

**Current posture:** public alpha (`0.1.0-alpha`). The `0.x` API can change between releases.

## Support levels

| Level             | Meaning                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supported (alpha) | The package is part of the intended core path and has a documented root contract. Its `0.x` API can change.                                                   |
| Experimental      | The package is useful for evaluation, but its lifecycle, compatibility, or performance contract is not release-ready. Do not make it a production dependency. |
| Deferred          | The package is intentionally outside the current integration path. There is no support or compatibility promise.                                              |

## Package status

| Package           | Level             | Intended use                 | Boundary                                   |
| ----------------- | ----------------- | ---------------------------- | ------------------------------------------ |
| `@synthryn/sytui` | Supported (alpha) | Preferred application facade | Import the package root; start with `run`. |

Alpha releases are not semver-stable: pin an exact version.

## Runtime baseline

- **Node:** Node.js 22.22.1+, 24.15+ or 26 is supported. Node `22.22.1` is the
  minimum because its `Intl.Segmenter` carries Unicode 17 data required by the
  shared grapheme contract.
- **Package policy:** the package manifest enforces `engines.node` as
  `>=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27`.
- **Runtime shape:** the TypeScript package targets Node; `@synthryn/sytui` also
  supports Bun `>=1.3 <2` through the same packaged Rust Node-API artifact.
  Rendering requires that matching native artifact. npm carries the addon for macOS (arm64, x64)
  and Linux glibc (x64, arm64), so consumers there need no Rust compiler. No consumer
  needs Go, Wasm, or a native accessibility library.
- **Authoring:** one persistent React root through the hooks of `@synthryn/sytui`, with
  `jsxImportSource: "@synthryn/sytui"` and the React peers declared in `package.json`. The root runs on the native
  host and requires no DOM or browser.
- **Terminal ownership:** one application owns one terminal lifecycle. Do not
  nest two raw-mode or alternate-screen owners.

## Platform qualification

Linux and macOS are active runtime support targets. Linux x64 glibc is the sole
required CI/release artifact cell (`linux-x64-gnu`); this does not make macOS
qualification optional. The complete native catalog retains Windows, ARM and
musl implementations without claiming that every cell is shipped or qualified.
WSL2 is the intended Windows development route, not a Windows integration claim.
The per-platform and per-terminal evidence (built, tested, receipt) is in
[Platforms](../platforms.md).
Release readiness requires named current-source native and installed-consumer
receipts for the selected target; historical route evidence does not qualify a
new artifact cohort.

## Terminal route matrix

Route selection is evidence-driven. `$TERM`, emulator names, or a peer's
identity never prove that optional control sequences are safe.

| Route                         | Implemented behavior                                                                                                                                                                                                                                                | Current claim                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Direct POSIX TTY              | Uses a validated platform and `TERM`, raw mode, and a terminfo-named encoder profile. Direct mode can own alternate screen, bracketed paste, cursor, and mouse when the route permits them.                                                                         | Supported for controlled use; a complete physical OS/emulator matrix is still pending.     |
| Windows ConPTY                | Uses ANSI VT through a validated ConPTY build (currently build `17763` or newer); missing or unsupported build evidence falls back to plain output.                                                                                                                 | Historical packed Node/Bun proof; current-source qualification pending; ANSI/cell-only.    |
| Pipe, redirected, or non-TTY  | Uses the plain profile, emits control-free visible output, and does not enter raw mode or interactive terminal modes.                                                                                                                                               | Supported fallback; it is not an interactive TUI route.                                    |
| `TERM=dumb`                   | Uses the plain profile even when stream flags are otherwise optimistic.                                                                                                                                                                                             | Supported fallback.                                                                        |
| `tmux`, `zellij`, or `screen` | Uses a conservative peer floor. Optional mouse and bracketed-paste modes remain disabled unless route-scoped evidence enables them.                                                                                                                                 | Supported degraded route; test the actual multiplexer before relying on optional features. |
| SSH route                     | Uses the same conservative peer floor as other non-transparent routes. Delayed or stale bytes are quarantined by route generation; the Node host admits caller-authenticated channels into isolated sessions and forwards only an allowlisted terminal environment. | Supported degraded route; no claim about every SSH proxy or terminal emulator.             |
| Unknown or malformed evidence | Fails closed to the plain profile rather than guessing an ANSI route.                                                                                                                                                                                               | Supported safety behavior.                                                                 |

The route admission policy accepts declared Windows ConPTY builds at or above
`10.0.17763`; that policy is broader than the tested physical matrix cell. The
physical evidence covers packed Node and Bun consumers only on Windows build
`10.0.26200`, at `80x24` to `40x8`, with Enter/q input and exact console-mode
restoration. ConPTY is a cell frontend, not a graphics renderer: unsupported
APC/image output is consumed by the bounded fallback path, and ConPTY alone
does not enable Kitty graphics.

Kitty, iTerm2, WezTerm, Ghostty, and other emulators may work through the
direct POSIX route when their injected platform and terminal evidence is
valid. SyTUI does not yet promise emulator-specific graphics, `modifyOtherKeys`,
or every OSC feature. Kitty keyboard press/repeat/release, super, hyper, and
base-layout fields are capability-gated and retain classic input as the
fallback when the route cannot prove support.

The parser has bounded handling for CSI, OSC, DCS, APC, UTF-8, paste, text,
mouse, focus, replies, resize, signals, EOF, and unsupported controls. A full
terminal-by-terminal semantic claim is intentionally narrower than that parser
surface.

## Lifecycle and error contract

1. `run` owns `SIGINT` and `SIGTERM` handlers for the duration
   of the run and removes them afterward. It also consumes raw Ctrl-C through
   the input path before application handlers see it.
2. A `run` that must leave process signals with its caller sets
   `advanced.interrupts: { signalPolicy: "caller" }`. Raw Ctrl-C still requests
   close through the input path unless `advanced.interrupts: { enabled: false }`
   is set. In-app exit is `useApp().exit()` or the handle's `exit()`; there is
   no other close path.
3. Every exit path shares one close operation. Source subscriptions
   are detached and the optional source `dispose` hook is invoked at most once.
   Teardown restores owned modes in reverse order and reports failures rather
   than swallowing them.
4. Render, input, write, route, capability, and terminal failures use typed
   errors or typed receipts. Host errors expose a stable `code`, `expected`,
   `received`, and actionable `remedy`; a primary failure and cleanup failure
   are retained together as an `AggregateError`.
5. A run returns an explicit `closed`, `eof`, or `unavailable` outcome. An
   unobserved source refresh failure is available through `lastError`, and
   `whenIdle()` waits for queued source renders.

Applications own their state and external resources. Core rendering requires
its matching packaged native artifact, but no service credentials, network
access, install script, or hidden state directory.

## Compatibility contract

- The current core contract is `sytui.core:0.15`. Contract `major.minor` is
  independent from package build versions; migrations branch on the contract
  revision, not the package patch number.
- Import package roots only. Internal source paths, workspace links, and
  repository `dist` directories are not consumer contracts.
- Every published package of one release carries the same version and pins its
  internal dependencies exactly. Adapter compatibility ranges remain separate
  from the core contract.
- Unknown critical features refuse with a typed remedy. Unknown optional
  capabilities remain explicit and are never silently treated as enabled.
- The packed-consumer check must pass from clean tarballs with no registry,
  network, credentials, lifecycle scripts, or workspace links.

### Historical keymap inspection package API migration

The package's `0.x` inspection API no longer exposes command definitions
through a layer's `commands` field. Update consumers to use `commandIds` for
stable identity and `bindings` for route details. `CommandKeymapInspection.truncated`
is required; when it is `true`, treat the snapshot as bounded and do not assume
it contains every command, binding, or diagnostic.

This was a package API migration within the `0.x` surface, not a
change to the then-current `sytui.core:0.11` wire/spec revision. Consumers
migrating this package API must not branch on that revision to select this shape.

## Release channels

- `latest` holds prod releases, versioned `0.1.0-alpha.N`; `next` holds nightly builds. There are
  no other channels.
- **Change policy:** the `0.x` API is not stabilized. Breaking changes are allowed with a
  migration note; deprecations document the replacement and removal target before removal.
- **Migration:** branch migration logic on the `sytui.core` contract `major.minor` revision and
  on-disk revision integers, never on a package patch or build number. Required unknown revisions
  refuse with a remedy; optional capabilities remain explicit and may degrade.

## Build, install, and run

```sh
npm i @synthryn/sytui react
```

A consumer should use the documented `@synthryn/sytui` entrypoint, with
`@synthryn/sytui/testing` only in development.

## Application integration constraints

Applications enter through `@synthryn/sytui`'s public facade. They must not depend on
host implementation modules or package-private source paths.

- If an application already owns process signals or terminal modes, call `run`
  with `advanced.interrupts: { signalPolicy: "caller" }` and pass one explicit
  handoff. Never create nested terminal owners.
- The application source remains the owner of its state, subscriptions, and
  resources; SyTUI only invokes the documented source lifecycle hooks.
- The SyTUI package graph must remain independent of application product modules,
  state directories, credentials, and generated repository state. This makes
  later extraction a package move rather than a product rewrite.
- Before extraction, verify root-only imports, clean packed consumers,
  preserved MIT notices, and the exact `sytui.core` manifest revision and
  hashes. Extraction must not change the contract identity accidentally.

## Known release gaps

The following are intentionally not hidden by the supported package label:

- no stable package version line yet;
- no complete macOS/Linux PTY, multiplexer, SSH-like, and proxied-stdio physical
  matrix; historical Windows/ConPTY evidence covers only the packed Node/Bun
  ANSI/cell consumer path described above;
- no two-week multi-user dogfood result or unrelated production-shaped
  consumer result;
- render metrics and diagnostics exist, but measured workload budgets are not
  yet a stable release gate;
- Extension registration still requires an application-owned manifest policy and
  isolated runner.

Until these gaps are closed and a clean release audit passes, describe SyTUI
as **alpha**, not stable production software.
