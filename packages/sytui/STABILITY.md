# SyTUI support and stability

This document is the current support boundary for the private SyTUI
incubator. It is deliberately more conservative than the implementation: a
green unit test does not by itself make a terminal, adapter, or package a
release commitment.

**Current posture:** private incubation alpha and controlled-consumer
candidate. SyTUI is not published to a registry, and no package is ready to be
called a stable public release. Every package currently reports version
`0.0.0` and `private: true`.

## Support levels

| Level                  | Meaning                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supported (incubation) | The package is part of the intended core path and has a documented root contract. It is suitable for controlled private consumers, but its `0.x` API can change. |
| Experimental           | The package is useful for evaluation, but its lifecycle, compatibility, or performance contract is not release-ready. Do not make it a production dependency.    |
| Deferred               | The package is intentionally outside the current integration path. There is no support or compatibility promise.                                                 |

## Package status

| Package                 | Level                  | Intended use                                                   | Boundary                                                                                                               |
| ----------------------- | ---------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `sytui`                 | Supported (incubation) | Preferred application facade                                   | Import the package root; use `createApp` or `runApp`.                                                                  |
| `@sytui/spec`           | Supported (incubation) | Versioned schemas, revisions, and conformance values           | Framework-, terminal-, and runtime-neutral contract.                                                                   |
| `@sytui/core`           | Supported (incubation) | Scene admission, layout/render values, lifecycle, and recovery | Headless; it does not own a TTY or terminal bytes.                                                                     |
| `@sytui/controllers`    | Supported (incubation) | Framework-neutral state and interaction controllers            | Headless; keyboard and pointer routes converge on semantic commands.                                                   |
| `@sytui/jsx`            | Supported (incubation) | Internal JSX runtime used by the facade                        | Use `sytui` and `sytui/jsx-runtime`; direct imports are not a consumer contract.                                       |
| `@sytui/primitives`     | Deferred               | Internal responsive-layout prototype                           | Conformance-only; not part of the application authoring path.                                                          |
| `@sytui/ui`             | Supported (incubation) | Internal component catalogue used by the facade                | Use `sytui/ui`; direct imports are not a consumer contract.                                                            |
| `@sytui/host-node`      | Supported (incubation) | Node input, terminal routing, writer, and teardown host        | Low-level host; ordinary applications should enter through `sytui`.                                                    |
| `@sytui/testing`        | Supported (incubation) | Deterministic component, frame, and user-event tests           | Development/test dependency; it does not replace a physical PTY test.                                                  |
| `@sytui/extension-sdk`  | Supported (incubation) | Declarative extension manifests and compatibility checks       | Use through `createSytuiExtensionAdapter`; package values remain bounded and value-only.                               |
| `@sytui/extension-host` | Experimental           | Supervised extension lifecycle behind the public facade        | Use a host-produced runner handle and execution gate; supported POSIX cells require a fail-closed OS/process boundary. |

The supported list is a controlled-use list, not a claim that the packages
are semver-stable or ready for an unpinned public install.

Unsupported platforms and runtimes are refused before artifact evaluation. On
supported POSIX cells, artifact code has no Node built-in
imports or filesystem, network, child-process, process, or environment
authority. That restriction applies to artifact code only: the SyTUI host
itself opens private runtime paths and spawns the isolated worker that executes
it; those host operations are not authority granted to artifact code.
Production admission fails closed when the OS/process boundary or Node
permission checks are unavailable. This is a defence-in-depth trust boundary,
not a formally verified sandbox, and it does not replace host review of
extension artifacts and policy.

## Runtime baseline

- **Node:** `>=22.22.1 <23` is the supported range. Node `22.22.1` is the
  minimum because its `Intl.Segmenter` carries Unicode 17 data required by the
  shared grapheme contract; CI also tests Node `22.23.2`.
- **Package policy:** every SyTUI manifest enforces `engines.node` as
  `>=22.22.1 <23`.
- **Runtime shape:** TypeScript packages target Node; `@sytui/host-node` also
  supports Bun `>=1.3 <2` through the same packaged Rust Node-API artifact.
  Rendering requires that matching native artifact. Consumers do not need a
  Rust compiler, Go, Wasm, or a native accessibility library.
- **Authoring:** native JSX uses `jsxImportSource: "sytui"` through
  `sytui/jsx-runtime` without React or framework peers. React via `@sytui/react`
  is also supported, with `jsxImportSource: "@sytui/react"` and the
  [React SDK's peers](../sytui-react/README.md). Both use the same native host;
  neither requires a DOM or browser.
- **Terminal ownership:** one application owns one terminal lifecycle. Do not
  nest two raw-mode or alternate-screen owners.

## Platform qualification

Linux and macOS are active runtime support targets. Linux x64 glibc is the sole
required CI/release artifact cell (`linux-x64-gnu`); this does not make macOS
qualification optional. The complete native catalog retains Windows, ARM and
musl implementations without claiming that every cell is shipped or qualified.
WSL2 is the intended Windows development route, not a Windows integration claim.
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

1. `runApp`/`runSytuiApp` owns `SIGINT` and `SIGTERM` handlers for the duration
   of the run and removes them afterward. It also consumes raw Ctrl-C through
   the input path before application handlers see it.
2. `createApp`/`createSytuiApp` is caller-managed and installs no process
   signal handlers. Raw Ctrl-C still requests close through the input path
   unless `advanced.interrupts: { enabled: false }` is set. The same nested
   `advanced.interrupts` option selects caller-managed process signals for a
   high-level `runApp`/`runSytuiApp` invocation.
3. `close()` and `dispose()` share the close operation. Source subscriptions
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

- The current core contract is `sytui.core:0.12`. Contract `major.minor` is
  independent from package build versions; migrations branch on the contract
  revision, not the package patch number.
- Import package roots only. Internal source paths, workspace links, and
  repository `dist` directories are not consumer contracts.
- If a future release is separately authorized, its packages must be versioned
  and pinned in lockstep when they leave incubation. Adapter compatibility
  ranges remain separate from the core contract.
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

This was a package API migration within the incubation `0.x` surface, not a
change to the then-current `sytui.core:0.11` wire/spec revision. Consumers
migrating this package API must not branch on that revision to select this shape. The
package release note and version transition will record the migration when a
versioned package line is authorized; until then, update the private package
consumer directly.

## Current release contract

The machine-readable baseline is `release-metadata.json`. It is repository
metadata and is intentionally excluded from package `files` allowlists while
the package set remains private. The current package manifests stay at `0.0.0`
and `private: true`; this is an incubation safeguard, not a claim that the
packages are ready to publish.

- **Current channel:** `incubation-alpha` only. It is a private,
  controlled-consumer state with no public registry artifact or release
  authorization.
- **Versioning:** the package set remains `0.0.0` until a separate release
  decision authorizes a versioned line. Internal SyTUI packages must continue
  to use the same exact version and exact internal dependency pins.
- **Change policy:** the `0.x` API is not stabilized. Breaking changes are
  allowed with a migration note; deprecations document the replacement and
  removal target before removal.
- **Migration:** branch migration logic on the `sytui.core` contract
  `major.minor` revision and on-disk revision integers, never on a package
  patch or build number. Required unknown revisions refuse with a remedy;
  optional capabilities remain explicit and may degrade.
- **Promotion:** beta and stable are future proposals, not current channels or
  publication promises. Each would require a new metadata revision, fresh
  evidence, and an explicit release decision before any version or publication
  change.

The release checks must verify that the package set remains private, all
internal pins are exact, the Node engine range remains `>=22.22.1 <23`, and the
host's Bun engine range remains `>=1.3 <2` before considering promotion.

## Build, install, and run

There is no registry install yet. From the current checkout:

```sh
npm --prefix packages/sytui run build
npm --prefix packages/sytui run pack:check
```

The second command is the clean-install proof for the facade and its local
runtime closure. A consumer should use the documented `sytui` and `sytui/ui`
entrypoints, with `@sytui/testing` only in development. Do not make a private
workspace link look like a published install.

## Application integration constraints

Applications enter through `sytui`'s public facade. They must not depend on
host implementation modules or package-private source paths.

- If an application already owns process signals or terminal modes, use `createApp` and
  pass one explicit handoff. Use `runApp` only when SyTUI owns the process
  signal boundary; a high-level runner that must leave signals with its caller
  uses `advanced.interrupts: { signalPolicy: "caller" }`. Never create nested
  terminal owners.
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

- no public registry artifacts or authorized stable package version line yet;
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
as **private incubation alpha**, not stable production software.
