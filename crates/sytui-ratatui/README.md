# sytui-ratatui

`sytui-ratatui` captures Ratatui's complete cell buffer as one validated,
pixel-free SyTUI `CellFrame`. It is an output adapter, not a Ratatui widget
runtime: Ratatui owns widget/layout/input semantics and SyTUI owns the
validated cell snapshot after capture.

The adapter targets Ratatui `0.28.1` with default features disabled. The
current upstream release is `0.30.2`, whose MSRV is Rust `1.88`; this workspace
is pinned to Rust `1.85`, so upgrading requires an explicit workspace MSRV
decision. The API used here is the stable `Buffer`/`Cell` representation and
`Backend` draw/cursor contract documented by Ratatui:

- <https://docs.rs/ratatui/0.28.1/ratatui/buffer/struct.Buffer.html>
- <https://docs.rs/ratatui/0.28.1/ratatui/backend/trait.Backend.html>
- <https://ratatui.rs/concepts/rendering/under-the-hood/>

`RatatuiCellFrameAdapter::translate` converts a complete `Buffer` in one Rust
call. `RatatuiBackend` is an optional in-process backend that retains the
complete buffer across Ratatui diff calls and exposes `frame()` after a draw.
No per-cell FFI occurs, and the backend never writes terminal, pixel, or
graphics commands.

`Buffer` origins are normalized to `(0, 0)` because `CellFrame` describes only
the captured viewport dimensions.

Ratatui colors become CellFrame-safe terminal literals (`default`, ANSI names,
`ansi256:<n>`, or `truecolor:<rrggbb>`). Only CellFrame's five attributes are
accepted: bold, dim, inverse, italic, and underline. Blink, hidden, and
crossed-out modifiers are rejected instead of silently losing style fidelity.

The captured frame has no SyTUI semantic or hit owner because Ratatui does not
provide those identities. Spans therefore use owner `0`, null hit/source
metadata, and no links. Native SyTUI styling/components must be applied only
after a panel is converted; this adapter does not claim to restyle Ratatui
widgets.

`RatatuiBackend` owns its retained buffer and cursor snapshot. Call `resize`
before the next draw when the host viewport changes; resize discards the old
buffer and cursor so no stale coordinates cross the boundary. Input remains a
Ratatui/application concern and is intentionally not exposed by this crate.
Unsupported backend operations such as `append_lines` return an I/O
`Unsupported` error. `clear` only resets the captured cell buffer.

Changing scene revision, profile hashes, or cursor shape allocates a fresh
checked frame identity before changing the observable metadata. Exhausted
identity space rejects the mutation without changing state. `set_frame_id` is
the explicit caller-owned baseline override for the next mutation.

## Incremental panel migration proof

`tests/panel_migration.rs` is a hermetic host proof, not a product renderer. It
uses the shared Ratatui layout split to place one native, styled SyTUI text
panel beside one Ratatui panel. The host keeps focus and input routing outside
both panels, then exercises:

- Tab focus transfer and text input delivered to the focused panel;
- a viewport resize applied to the shared layout and Ratatui backend;
- forced complete-cell capture through `RatatuiBackend::frame`, followed by
  `CellFrame::validate`.

Run it with:

```sh
cargo test -p sytui-ratatui --test panel_migration --locked
```

This proof does not automatically migrate or restyle a Ratatui widget. The
adapter preserves only CellFrame's five style attributes, and captured Ratatui
spans intentionally have external owner `0`, no semantic or hit owner, and no
links. Focus, commands, and resize ownership remain application concerns. The
next panel step is therefore an explicit replacement of one Ratatui widget by
one native SyTUI component, with its own semantic, focus, input, resize, and
fallback checks; it is not a rewrite of the remaining Ratatui UI.
