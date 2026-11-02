# Terminal model

SyTUI renders a semantic scene into terminal cells. The terminal model keeps
application intent separate from terminal bytes so the same screen can remain
readable when optional controls are unavailable.

## From TSX to a frame

1. TypeScript renders a component tree through `sytui` and `sytui/ui`.
2. The native runtime admits the semantic tree and resolves state, focus,
   layout, styles, and hit targets.
3. Rust produces a cell-first frame: bounded text, Unicode-safe widths, style,
   and semantic ownership are retained together.
4. The terminal session chooses a route-scoped output profile and commits
   bytes only after the frame and route evidence are valid.

TypeScript owns components, application state, and actions. Rust owns retained
tree semantics, layout, text and cells, frame rendering, terminal lifecycle,
and input parsing. Application code should not write cursor movement or
terminal protocols beside the public facade.

## Cell-first output

Cell output is the portable result, not a degraded afterthought. A plain
profile emits control-free visible output and does not enter raw mode or
interactive terminal modes. A narrow or no-color screen still carries labels,
state, focus, and useful values. Test those semantics at 20 columns before
depending on a larger terminal.

The native runtime can promote selected PaintIR text to raster output when
compositing requires it. Raster text is not terminal-selectable, so first-party
surfaces retain bounded semantic text and copy/search metadata. That metadata
is not an OS accessibility bridge.

## Rich content is capability-gated

`Media` (also exported as `Image`) is a host-neutral surface. It does not
decode bytes or emit a terminal protocol itself. Give it an accessible `alt`,
explicit cell `bounds`, a validated base64 source, and a host-owned lease.

Images are admitted only when the host capability and a matching active lease
are present. Missing capability, stale generation, forged or mismatched
leases, unsupported metadata, cancellation, and oversized payloads fall back
to sanitized `alt` text. Dispose the capability handoff after the owning
session releases its leases.

The same rule applies to other optional controls: unknown capabilities remain
explicit and are never silently treated as enabled. A route that cannot prove
an optional feature uses a bounded fallback rather than guessing.

## Terminal routes

Route selection is evidence-driven. `$TERM`, an emulator name, or a peer's
identity never proves that an optional control sequence is safe.

| Route                                | What SyTUI does                                                                                                                                                                                     | What to rely on                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Direct POSIX TTY                     | Uses validated platform and `TERM` evidence, raw mode, and a terminfo-named encoder profile.                                                                                                        | Controlled interactive use; the complete physical OS/emulator matrix is still pending. |
| Windows ConPTY                       | Uses ANSI VT through a validated ConPTY build; unsupported build evidence falls back to plain output.                                                                                               | Packed Node/Bun ANSI and cell path; no Kitty graphics.                                 |
| Pipe, redirected, or non-TTY         | Uses the plain profile without raw mode or interactive terminal modes.                                                                                                                              | Control-free visible output, not an interactive TUI promise.                           |
| `TERM=dumb`                          | Forces the plain profile even when stream flags look optimistic.                                                                                                                                    | Supported plain fallback.                                                              |
| `tmux`, `zellij`, or `screen`        | Uses a conservative peer floor.                                                                                                                                                                     | Enable mouse or bracketed paste only with route-scoped evidence.                       |
| SSH or another non-transparent route | Uses the conservative peer floor and quarantines delayed bytes by route generation. The host can admit caller-authenticated channels into isolated sessions without inheriting process environment. | Degraded interaction; no promise for every proxy or emulator.                          |
| Unknown or malformed evidence        | Fails closed to the plain profile.                                                                                                                                                                  | Safe visible output rather than guessed ANSI controls.                                 |

ConPTY is a cell frontend, not a graphics renderer. Unsupported APC/image
output is consumed by the bounded fallback path, and ConPTY alone does not
enable Kitty graphics. SyTUI does not promise emulator-specific graphics,
`modifyOtherKeys`, or every OSC feature without a physical compatibility
matrix. Kitty keyboard press/repeat/release, super, hyper, and base-layout
fields are exposed only after a route-scoped Kitty capability probe; unknown
or unsupported terminals keep the classic input path unchanged.

## Graphics renderer

Rich paint (rounded corners, gradients, shadows, translucent surfaces) renders
through the Kitty graphics protocol when the native session proves it on the
current terminal: cell and window pixel geometry, RGBA upload, static
placement and cleanup, all for the current session, route and resize
generation. Proof is probed on a direct terminal and over SSH. Inside `tmux`,
`zellij`, `screen` or Mosh, and whenever proof is missing, rejected or stale,
the same layout renders with cells: rounded box-drawing frames, solid
backgrounds and no translucency. Layout, focus order and hit regions never
change between the two.

Set `SYTUI_RENDERER=cell` to skip graphics probing and always render cells.

## Style environment and no-color negotiation

The host resolves one `styleEnvironment` for the app and supplies the same
snapshot to the source render context and `app.styleEnvironment`. Inspect that
property when an application needs to explain why a screen is monochrome or
using ASCII glyphs; do not infer capabilities from a terminal brand.

Ambient `NO_COLOR` follows its presence contract:

- Missing `NO_COLOR` means no no-color request.
- An empty `NO_COLOR` value is also treated as unset.
- Any non-empty value, including `0` or `false`, requests no color.

On an otherwise interactive TTY, a non-empty `NO_COLOR` keeps the validated
interactive route but resolves `noColor: true` and
`ascii: true`, with `colorDepth: "monochrome"`. It does not grant or remove
mouse, raw-mode, or other terminal capabilities. `COLORTERM` and `TERM`
negotiate color depth only when the route can prove color output:
`COLORTERM=truecolor` or `24bit`, or a `TERM` containing `truecolor` or `24bit`,
selects `truecolor`; a `TERM` containing `256color` selects `ansi256`; and
other validated color TTYs use `ansi16`.

Non-TTY output and `TERM=dumb` fail closed to the plain profile, even when
other hints look optimistic. The route does not enter raw mode or interactive
terminal modes, and its style environment reports `ascii: true`,
`noColor: true`, and `colorDepth: "monochrome"`. Unknown or malformed route
evidence uses the same safe fallback. A theme or explicit color token cannot
upgrade a no-color environment; it is lowered to the default terminal color.
Conflicting style-environment overrides are rejected rather than used. For
token and alias authoring, see [themes and utilities](../guides/themes-utilities.md).

`className` utilities still provide layout, spacing, state, and emphasis in a
no-color environment. Semantic `fg-*`, `bg-*`, and `border-*` utilities are
compiled normally, then lower their color paint to the terminal default.
Focus, hover, selected, and active state cues retain `inverse`, while disabled
content retains `dim`, so state remains observable without color. See [style
authoring](../getting-started/styling.md) for the utility surface.

## Native artifact selection

The host package uses one packaged Node-API artifact for the selected OS,
architecture, and Linux libc. Its manifest declares runtime ABI `node-api-4`,
the `.node` artifact directory `dist/native`, and `fallback: false` for
installation. It does not download a binary at runtime or switch to a
JavaScript renderer when an artifact is unavailable.

The declared cells are:

- `darwin-arm64` and `darwin-x64`;
- `linux-arm64-gnu`, `linux-x64-gnu`, `linux-arm64-musl`, and
  `linux-x64-musl`;
- `win32-arm64` and `win32-x64`.

The catalog does not promise that every cell is included in a package.
`requiredReleaseCells` requires Linux x64 glibc for CI/release availability;
optional included cells retain the same provenance and reproducibility checks.
Every available cell has its corresponding artifact and attestation. A missing
selected, corrupted, incompatible, or unverifiable artifact
fails closed. See [support and stability](../support/index.md) for the
validated runtime cells and [troubleshooting](../support/troubleshooting.md)
for the error-code remedies.

## Accessibility stays semantic

The Rust-owned `accessibility:0.5` contract carries role, accessible name,
description, value, checked/disabled/expanded/selected state, relationships,
and live-region policy. Give every interactive surface a stable accessible
name and a keyboard route; use pointer input as a second route when the
selected terminal supports it. Disabled controls retain semantic identity but
do not dispatch, and empty or failure surfaces retain a useful name and
message.

This is framework metadata and a bounded textual view, not OS screen-reader
parity. SyTUI does not itself publish UIAutomation, AT-SPI, AccessKit, or
another platform accessibility tree. An optional cooperating host must supply
its own bridge and evidence before claiming platform support.
