# Terminal model

SyTUI renders a semantic scene into terminal cells and, with current graphics
proof, pixel surfaces. Application intent stays separate from terminal bytes
so the same screen can remain readable when optional controls are unavailable.

## From TSX to a frame

1. TypeScript renders a component tree through `sytui` and `sytui/ui`.
2. The native runtime admits the semantic tree and resolves state, focus,
   layout, styles, and hit targets.
3. Rust builds a bounded `PaintList` retained in every committed frame's
   `FramePaintSnapshot`, including cell-only and graphics-budget fallback frames.
   Native text display, semantic, copy/search channels and source mappings use
   shared immutable storage across frames.
4. The cell backend lowers cell-coordinate paint plus a `CellSidecar` of shaped
   text and overlay membership to surfaces, a screen buffer, diff, and ANSI.
   Graphics planning consumes device-pixel paint when the route has proof.
5. The terminal session chooses a route-scoped output profile and commits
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

`Image` is a host-neutral surface. It does not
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
the same layout uses the cell backend. Layout, focus order and hit regions do
not change merely because graphics are unavailable.

Set `SYTUI_RENDERER=cell` to skip graphics probing and always render cells.

The Kitty route builds both device-pixel paint and, on a render-cache miss,
transient cell-coordinate paint. Their geometry, length scaling and implicit
border widths differ: pixel paint cannot supply faithful cell borders/radii
without pixel-to-cell guessing. Shared native text sources avoid duplicating
their channel storage. Pixel paint and actual raster coverage identify the
surfaces that cells must leave to graphics.

### Cell degradation rules

| Rich paint      | Cell output                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rounded borders | Rounded box-drawing corners; ASCII corners when requested. Rounded clips bound content by a rectangle, not a curved mask.                                        |
| Borders         | One-cell edge lines, including a rounded box's border color without a width; wider edges become solid fills.                                                     |
| Gradients       | Per-cell sampled backgrounds, converted to the negotiated color depth.                                                                                           |
| Shadows         | Omitted.                                                                                                                                                         |
| Opacity         | Composited over a known opaque backdrop. Colored output with an unknown backdrop reports `SYTUI_STYLE_UNSUPPORTED_PROPERTY`; monochrome keeps content unblended. |
| Bold / italic   | Terminal emphasis.                                                                                                                                               |
| Custom visuals  | Authored cell fallback, or a semantic `label[: value]` summary in the reserved box.                                                                              |

These approximations are not pixel parity. In particular, a group opened
over a gradient fades into the gradient color at the group's middle cell.

Paint carries `PaintColor.palette` (`Default`, `Ansi16`, `Ansi256`) alongside
RGBA. Fills and borders keep an authored palette entry while compositing has
not changed its RGB; border paint also carries the ASCII glyph choice. The
`CellSidecar` supplies wrapping, input scrolling, caret, selection and text-run
styles, not a separate fill/border style path.

### Upload budgets and residency

The terminal bridge admits at most 4 MiB of new decoded uploads per frame,
with an aggregate 8 MiB framed-upload ceiling and 16 MiB decoded-image
residency quota. Resident images do not consume upload allowance. Visible
resources take priority over overscan, with least-recently-used residency
evicted within those classes; placements are deleted before their images.

A surface whose upload the budget defers is painted as cells until its image
is resident, so no region stays blank; the next submitted plan places the image
and drops the cell paint. Deferred uploads retry on a later submitted plan,
without waiting for an upload slot. They do not schedule their own frame.
Over-quota working sets can churn.

Resize invalidates the old geometry and reopens a bounded probe startup window
for the new generation. Graphics can rebuild once new proof arrives rather
than staying permanently on cells. See the [terminal route qualification
matrix](../support/terminal-routes.md) for protocol evidence and pending physical
pixel and SSH checks.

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

A declared `border-default` with positive border width still draws in the
terminal foreground; wider default-colored edges use reverse-video blanks.
This preserves authored borders under `NO_COLOR`. A border color without a
width on a rounded box is a one-cell rounded line in the padding cell of each
side that has padding; on a square box it paints nothing on either route. Width alone without a
border color, `transparent`, and `inherit` do not paint an edge. An explicit
default background is transparent paint and does not clear a cell underlay.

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

The Rust-owned `accessibility:0.6` contract carries role, accessible name,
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
