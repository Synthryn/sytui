# Support and stability

SyTUI is **private incubation alpha** for controlled consumers. Every package
currently reports version `0.0.0` and `private: true`; no package is published
to a public registry, and no package is ready to be called stable. Read the
[canonical support and stability matrix](../reference/stability.md) for the
complete release boundary.

## What supported means

**Supported (incubation)** means that a package belongs to the intended core
path and has a documented root contract. It is suitable for controlled private
consumers, but its `0.x` API can change.

**Experimental** means that a package is useful for evaluation but its
lifecycle, compatibility, or performance contract is not release-ready. Do
not make it a production dependency.

**Deferred** means that a package is intentionally outside the current
integration path. There is no support or compatibility promise.

The preferred application path is the `sytui` facade and its `sytui/ui`
catalogue. `@sytui/testing` is for deterministic development and test
coverage. Low-level host and extension packages are controlled-integration
surfaces, not a promise that every platform or terminal route is supported.

## Runtime baseline

| Runtime                  | Declared range  | Validated baseline |
| ------------------------ | --------------- | ------------------ |
| Node.js                  | `>=22.22.1 <23` | Node `22.23.2`     |
| Bun (`@sytui/host-node`) | `>=1.3 <2`      | Bun `1.3.14`       |

Node `22.22.1` is the minimum because controller grapheme editing follows the
Unicode 17 data bundled by `Intl.Segmenter`; CI also runs that corpus on Node
`22.23.2`. Bun uses the same Node-API native boundary; it has no alternate
loader, polling loop, renderer, or JavaScript fallback. An engine range is not
evidence that an untested runtime or platform is release-supported.

## Native artifact cells

Linux and macOS are active runtime support targets. Required CI/release
availability is limited to Linux x64 glibc (`linux-x64-gnu`); macOS still needs
its own exact-artifact and installed-consumer qualification. No platform is
release-qualified merely by being an active target.

The host selects one available artifact for the current OS, architecture, and
Linux libc. The retained implementation catalog is broader than any one package:

- macOS: `darwin-arm64`, `darwin-x64`;
- Linux: `linux-arm64-gnu`, `linux-x64-gnu`, `linux-arm64-musl`,
  `linux-x64-musl`;
- Windows: `win32-arm64`, `win32-x64`.

Windows, ARM and musl catalog entries remain unverified unless a named current
cohort supplies the required evidence. WSL2 is the intended Windows development
route, not a Windows integration claim. Optional cells may be absent; every
included artifact still requires authenticated provenance and clean release
reproducibility.

The artifact configuration uses format `0.2`, with `requiredReleaseCells`
separate from the full catalog. Runtime ABI remains `node-api-4`, with packaged
`.node` files and provenance attestations. It does not download a missing binary and does not
fall back to a JavaScript renderer. Unsupported platforms and runtimes are
refused before artifact evaluation. A missing or corrupted artifact is a
packaging or runtime failure, not a reason to choose an older engine.

## Terminal route boundary

Direct POSIX TTY use is supported for controlled testing with validated route
evidence, raw mode, and a terminfo-named encoder profile. Historical Windows ConPTY
receipts cover packed Node/Bun ANSI and cell consumers on Windows
build `10.0.26200`, at `80x24` to `40x8`, with Enter/q input and exact
console-mode restoration. The admission policy accepts declared ConPTY builds
at or above `10.0.17763`; that broader policy is not the physical test
matrix or current-source release qualification.

Pipes, redirected streams, non-TTY output, `TERM=dumb`, and routes without
proved optional capabilities use a control-free plain profile. This is a
supported fallback, not an interactive PTY promise. Multiplexer and SSH-like
routes use a conservative peer floor; test the actual route before relying on
mouse, bracketed paste, hyperlinks, graphics, or emulator-specific controls.

The route parser has bounded handling for common control families, but parser
coverage is not a terminal-by-terminal semantic claim. `$TERM`, an emulator
name, or a peer identity never proves optional control safety. Unknown or
malformed evidence fails closed to plain output.

## Accessibility boundary

The Rust-owned `accessibility:0.6` contract carries roles, names,
descriptions, values, checked/disabled/expanded/selected state, relationships,
and live-region policy. Every interactive surface needs a stable accessible
name and a keyboard route; add pointer activation when the selected route
supports pointer input. Disabled controls retain semantic identity but do not
dispatch. Empty and failure surfaces keep a useful name and message.

These are framework semantics and a bounded textual view, not OS screen-reader
parity. SyTUI does not itself publish UIAutomation, AT-SPI, AccessKit, or
another platform accessibility tree. An optional cooperating native host must
provide its own bridge and evidence before claiming platform support.

## Related guidance

- [Concepts](../concepts/index.md) - the authoring and ownership model.
- [Terminal model](../concepts/terminal-model.md) - cells, routes, rich
  capability fallback, and native artifacts.
- [Lifecycle](../concepts/lifecycle.md) - state, actions, ownership, and
  teardown.
- [Troubleshooting](troubleshooting.md) - error-code remedies and route checks.
