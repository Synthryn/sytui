# SyTUI architecture

SyTUI has a TypeScript authoring and control plane and a Rust native execution
plane. The public facade keeps those planes separate: applications describe a
component tree and handle actions in TypeScript, while `sytui-native-session`
owns the native session and prepares frames for the Node host to write.

This page records the ownership boundaries that contributors should preserve,
including the native crates and the event handoff.

## Boundary at a glance

```text
Application
    |
    v
TypeScript authoring and control plane
  sytui facade -> TSX components -> reconciliation -> source state/actions
    |
    | bounded, revisioned mutations and semantic input records
    v
@sytui/host-node (TypeScript adaptation, Node loader, process streams, output writer)
    |
    | private Node-API/session ABI
    v
sytui-napi (thin Rust Node-API binding)
    |
    v
sytui-native-session (Rust native session implementation core)
    |
    +--> sytui-engine    (retained tree -> layout -> PaintList -> text/cells + graphics)
    +--> sytui-frontend  (owner-thread frontend dispatch)
    +--> sytui-protocol  (encoded mutation/event values and spec revisions)
    +--> sytui-terminal  (terminal lifecycle, input parsing, capabilities, IO)
    |
    | framed output returns through sytui-napi and @sytui/host-node
    v
Physical terminal output (single writer in @sytui/host-node)
```

The TypeScript side does not become a second native renderer. It owns the
application-facing representation and interaction policy, and it adapts those
values to the native protocol. `sytui-protocol` owns encoded mutation and event
values and spec revisions. `sytui-native-session` is the Rust implementation
core: it owns session state, retained-engine coordination, scheduling, and
terminal lifecycle, and depends on `sytui-engine`, `sytui-frontend`,
`sytui-protocol`, and `sytui-terminal`. `sytui-napi` is a thin Node-API binding
that registers JavaScript classes, converts boundary arguments, and delegates
to `sytui-native-session`; the Rust dependency points from the adapter to the
core, never the reverse. `@sytui/host-node` supplies the TypeScript adaptation,
loads the packaged `sytui-napi` addon, and owns the Node process adapter and the
single physical output writer. The private Node-API/session ABI is the
shared contract between those adapters; it carries commit witnesses, input
provenance, framed output, queue counts, and wake/drain coordination, but it is
not the native session implementation. The Rust side does not evaluate
components or invoke application callbacks.

Semantic role, name, state, and disclosure policy follows the same boundary:
`sytui-protocol` is the Rust authority for the closed `accessibility:0.6`
vocabulary, while `@sytui/spec` publishes generated TypeScript, Python, and Go
projections. A frontend may author a semantic value, but it must not invent a
second role or state policy. The projection describes framework metadata and a
textual view; it does not imply UIAutomation, AT-SPI, AccessKit, or
screen-reader parity on a terminal route.

## Ownership map

The path in each row is the first place to inspect when changing that
responsibility. Keep a change in the owning layer unless a contract explicitly
requires a boundary change.

| Responsibility                                                                                                           | Owner                  | Source and focused validation                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Public facade, source state, lifecycle, native bridge, input/action routing                                              | `sytui`                | [`packages/sytui/src/`](../packages/sytui/src/); `npm --workspace=sytui run test`                                      |
| Application components and widgets                                                                                       | `@sytui/ui`            | [`packages/sytui-ui/src/`](../packages/sytui-ui/src/); `npm --workspace=@sytui/ui run test`                            |
| TSX element evaluation, reconciliation, and action registry                                                              | `@sytui/jsx`           | [`packages/sytui-jsx/src/`](../packages/sytui-jsx/src/); `npm --workspace=@sytui/jsx run test`                         |
| Stateful keyboard, pointer, focus, and domain controllers                                                                | `@sytui/controllers`   | [`packages/sytui-controllers/src/`](../packages/sytui-controllers/src/); `npm --workspace=@sytui/controllers run test` |
| Framework-neutral semantic and lifecycle primitives                                                                      | `@sytui/core`          | [`packages/sytui-core/src/`](../packages/sytui-core/src/); `npm --workspace=@sytui/core run test`                      |
| Versioned semantic contract and generated contract artifacts                                                             | `@sytui/spec`          | [`packages/sytui-spec/src/`](../packages/sytui-spec/src/); `npm --workspace=@sytui/spec run test`                      |
| Deterministic headless conformance and diagnostics                                                                       | `@sytui/testing`       | [`packages/sytui-testing/src/`](../packages/sytui-testing/src/); `npm --workspace=@sytui/testing run test`             |
| TypeScript host adaptation, Node loader, process-stream adapter, and physical output boundary                            | `@sytui/host-node`     | [`packages/sytui-host-node/src/`](../packages/sytui-host-node/src/); `npm --workspace=@sytui/host-node run test`       |
| Rust native session implementation core (session state, orchestration, engine and terminal coordination)                 | `sytui-native-session` | [`crates/sytui-native-session/src/`](../crates/sytui-native-session/src/); `npm run check:rust`                        |
| Thin Node-API binding (JavaScript registration and argument conversion)                                                  | `sytui-napi`           | [`crates/sytui-napi/`](../crates/sytui-napi/); `npm run check:rust`                                                    |
| Encoded mutation and event values, plus spec revisions                                                                   | `sytui-protocol`       | [`crates/sytui-protocol/`](../crates/sytui-protocol/); `npm run check:rust`                                            |
| Native retained tree, layout geometry, Unicode/text cells, composition, frame rendering, frame diff, and render encoding | `sytui-engine`         | [`crates/sytui-engine/`](../crates/sytui-engine/); `npm run check:rust`                                                |
| Native terminal lifecycle, platform operations, input parsing, capabilities, and terminal IO                             | `sytui-terminal`       | [`crates/sytui-terminal/`](../crates/sytui-terminal/); `npm run check:rust`                                            |

First-party package and crate edges are allowlisted in
[`scripts/check/dependency-edges.json`](../scripts/check/dependency-edges.json). The
`npm run check:dependencies` gate reads root/workspace npm manifests and Cargo
workspace metadata; unlisted or stale edges fail, including acyclic edges that
cross an ownership boundary. Review architecture changes before updating this
policy.

## Renderer seams: shipped and gated

The renderer derives cell and graphics output from bounded native paint lists.
The retained scene and separately admitted custom surfaces meet at native paint
and resource admission, not at a second renderer in TypeScript.

### Shipped seams

| Concern                    | Verified seam                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Boundary rule                                                                                                                                                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability profile         | `CapabilityLedger.snapshot` in [`@sytui/host-node`](../packages/sytui-host-node/src/capability.ts) returns `CapabilityLedgerSnapshot`; its nested `.capabilities` is the spec `CapabilitySnapshot`. [`createPublicNativeBridge`](../packages/sytui/src/native-public-bridge.ts) passes that nested snapshot as `NativeCapabilitySnapshot`; [`CommitContext::from_napi`](../crates/sytui-napi/src/session.rs) validates it and `frame_options` lowers it to engine `AnsiCapabilities`. [`TerminalCapabilityProbe` and `TerminalCapabilities`](../crates/sytui-terminal/src/capabilities.rs) are the platform evidence seam. | `CapabilityProfile` is not a shipped type. Do not introduce one by merging capability evidence, output selection, and terminal modes: those are separate inputs with separate owners.                                                                                                                           |
| Style IR                   | `StyleIR` is the alias for `DeclaredStyleIR` in [`@sytui/core` style.ts](../packages/sytui-core/src/style.ts); `compileStyle` returns it inside `StyleCompilation`; `ir.paint` carries cell colors and the rich paint (per-edge borders, radii, gradient, shadow, opacity, typography, `cellFallback`) in DeclaredStyleIR 0.5. [`StyleRetention.resolveForHost`](../packages/sytui-jsx/src/style-retention.ts) maps its layout, paint, interaction, and glyph values to bounded `SlicePropertyValue`s, and [`HostIdentity`](../packages/sytui-jsx/src/host-identity.ts) emits style mutations.                             | Core owns authoring and theme lowering; JSX owns retention and mutation encoding; native code receives scalar style values, never the TypeScript IR object.                                                                                                                                                     |
| Paint IR                   | Native [`PaintIR`/`PaintList`](../crates/sytui-engine/src/paint/mod.rs) is the retained, bounded, renderer-neutral list of `PaintNode`s. The [frame pipeline](../crates/sytui-engine/src/frame_pipeline.rs) derives graphics from it. TypeScript [`StylePaintIR`](../packages/sytui-core/src/style.ts) remains the separate authoring style shape; [`stylePropertyMap`](../packages/sytui-jsx/src/style-retention.ts) emits bounded style mutations rather than the native IR.                                                                                                                                             | The native engine owns `PaintIR`; the TypeScript style IR does not cross the boundary as the same object. [`LayoutMapper::map_styles_for_parent`](../crates/sytui-engine/src/layout_mapping.rs) deliberately ignores paint keys, and paint is never written directly to a terminal.                             |
| Separate graphics artifact | [`CustomSurfaceRenderDescriptor` and `CustomSurfaceSnapshot`](../packages/sytui-core/src/custom-surface.ts) are semantic/native visual artifacts. [`renderNativeCustomSurface`](../packages/sytui-host-node/src/custom-surface.ts) calls the N-API `render_custom_surface`, which delegates to engine `render_custom_surface` in [`custom_surface.rs`](../crates/sytui-engine/src/custom_surface.rs).                                                                                                                                                                                                                      | A custom-surface receipt/snapshot is separate from the retained mutation batch. `mountCustomSurface` may project its admitted result into ordinary semantic nodes, but the artifact itself is not a direct cell or terminal escape hatch. `NativeArtifactManifest` remains package-load identity, not graphics. |

`CapabilityProfile` is not a shipped type. The native `PaintIR`/`PaintList`
representation is shipped by `sytui-engine` and is separate from the
TypeScript `StylePaintIR` authoring shape; keeping those names distinct makes
the ownership and validation at this boundary explicit.

### Mutation-to-output path

The verified normal-frame path is:

```text
HostIdentityReconciler.reconcile
  -> HostIdentityReconciler.#finish (private)
       -> encodeSliceMutationBatch
  -> NativeSession::commit_with_context_handle
  -> SessionState.work: PendingWork::Commit
  -> worker_loop -> execute_commit -> apply_pending_commit
  -> Engine::apply_batch
  -> Engine::layout or Engine::layout_with_overlays
       -> LayoutMapper::map_state_with_count
       -> LayoutAdapter::solve_incremental_with_cache
  -> Engine::commit_frame_with_options
       -> retained_render::build_retained_paint -> FramePaintSnapshot
       -> frame_pipeline::build_composite
            -> CellSidecar (text layout and overlay membership)
            -> cell_backend (cell-coordinate PaintList -> PaintSurface)
            -> compose -> CompositeFrame / ScreenBuffer
       -> frame_pipeline::finish_frame
            -> diff_frames -> encode_frame_diff_with_options -> AnsiFrame
  -> write_commit_output -> NativeTerminal::write_frame
       -> NativeTerminal::take_output
       -> SessionState.output: OutputRecord
          and SessionState.completed: CompletedCommit
  -> NativeSession::drain_output_with_provenance_handle / drain_events_handle
  -> NativeFacadeOutputQueue.queue -> drainNativeFacadeOutput
  -> NodeTerminalHost.writeNativeOutput -> nativeOutputWrite
  -> TerminalSession.send -> SerializedWriter
```

`SessionState.work` is the bounded native work queue; `SessionState.output` and
`SessionState.completed` are bounded ready queues. The host output queue drains
framed records in order and the host's serialized writer is the sole physical
writer on the public native route. A wake handler schedules a drain; it is not
the frame payload.

### Graphics surfaces and promoted text

On the Kitty route the graphics plan stacks surfaces by one global painter
order: each placement's `z_index` is the painter position of the first paint
node it owns, walking stacking contexts hierarchically, so a layer above base
content stacks above every surface it overlaps. A promoted context owns the
requested contexts beneath it; they are not repeated as second surfaces.

Text that cells cannot draw exactly (group opacity, transforms, rounded or
partial clips, authored `fontWeight`, `fontFamily` or `fontSize`) is drawn into
the promoted surface by the engine's long-lived font system and glyph atlas
(`text_raster`), breaking lines where the cell layout breaks them. The cell
layer keeps the text of exactly the anchors the plan records as drawn, but
conceals its glyphs (SGR 8), so selection, copy and the native frame still read
it. Text whose
policy is `required`, text without a color to composite (a terminal-default
foreground, reverse video), and text that a clip leaves whole and nothing
fades or transforms, stays on cells. Copy and search read the anchor's
source text, never the pixels. An explicit `background: default` fills cell
overlays with the terminal's own background; an absent or `transparent`
background leaves the underlay.

### Gated direction

New capability or graphics contracts must first gain an explicit versioned
contract, an owning package or crate, bounded admission, and an independent
validation path. Extend the existing capability snapshot, native `PaintIR`,
`DeclaredStyleIR`, cell/graphics lowering, or custom-surface artifact only at the
seams above. Do not add an alternate TS renderer, a new layout paint input, or
a direct terminal writer as a shortcut.

### Paint snapshots and native text

Every accepted `CommittedFrame` carries a `FramePaintSnapshot`, including
cell-only frames and graphics-budget fallbacks. It holds an immutable
`Arc<PaintIR>` (`PaintList`) and an optional pixel-geometry identity: absent for
cell-coordinate paint, present for device-pixel paint. Graphics planning
consumes this snapshot rather than rebuilding its paint. Retained paint is
charged to the rich-style residency budget for both the frame and engine cache.
Paint admission limits apply even when graphics are unavailable.

`NativeTextSource` shares display, semantic, copy, and search channels as
`Arc<str>`, and source mappings as `Arc<[PaintTextRange]>`. Equal channels share
storage; the per-node `NativeTextSourceCache` reuses sources across frames and
is invalidated by text/source mutations and node removal. Raster promotion
does not discard those semantic channels; it does lose native terminal text
selection for the rasterized glyphs.

### Cell lowering and degradation

The cell backend walks the paint tree, not a second retained-style paint path.
`Rect::border_edge` distinguishes border edges from fills;
`NativeTextAnchor` locates text. A per-frame `CellSidecar`, keyed by placement
source order (`stacking.order`), supplies shaped `TextFrame`s and overlay
membership. It preserves wrapping, wide graphemes, input viewport/scroll,
caret, selection, source maps, and bounded overlay deduplication. It is not
stored on the snapshot. Text layout still reads retained nodes and their
text-run styles; fill/border palette identity and border glyph profiles travel
on paint nodes.

| Paint feature               | Cell result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rectangular / rounded clips | Bounding-box clipping; rounded radii choose border corners, not a curved content mask.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Borders and radii           | One-cell edges use box-drawing lines; rounded corners use `╭╮╰╯`. `glyphProfile: ascii` uses `+` or `.` / `'` corners. Dashed `┄┆`, dotted `┈┊` and double `═║╔╗╚╝` sides keep their own glyphs per side (ASCII: `-!`, `.:`, `=I` with `#` corners); wider edges use solid cells in any style. Outlines draw as a ring outside the border box at `outline-offset` (D-05 cells per axis) and never change layout.                                                                                                                 |
| Linear / radial gradients   | Background sampled per cell, then encoded at the selected color depth; monochrome emits no color codes.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Shadows                     | Cell approximation: offset and spread are whole cells (D-05, a non-zero length is at least one cell; spread uses the row size), blur and corner radii are dropped. An outer shadow is the box moved by the offset and grown by the spread, minus the box, composited over the backdrop at no less than 25% alpha so it survives 256-colour quantisation; an inset shadow is the strip inside the box edge that the offset uncovers. A ring (`ring-*`) is a spread-only shadow. Only the first visible `box-shadow` layer paints. |
| Group opacity               | Fills, borders, gradients, and text composite against a known opaque backdrop. Without one (the terminal-default canvas) the content shows unfaded and the committed frame carries a non-fatal `SYTUI_STYLE_UNSUPPORTED_PROPERTY` `FrameWarning` (surfaced as `NativeSessionDiagnostics.frameWarnings`) with an opaque-backdrop remedy; the same applies to translucent fills. Monochrome keeps content unblended.                                                                                                               |
| Bold / italic               | Terminal SGR emphasis.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Custom paint                | Authored `Solid` / `Text` fallback; `Unsupported` uses a semantic `label[: value]` summary in the reserved box.                                                                                                                                                                                                                                                                                                                                                                                                                  |

The backdrop is read per cell from what was painted there, so a translucent
swatch never composites against an unrelated sibling; gradient-backed content
sees the gradient color of its own cells, and a group opened over a gradient
fades into the color at the group's middle cell. Partial-alpha borders sample
the backdrop once, at the middle of their box. These are cell
approximations, not pixel-equivalent compositing.

### Filters, conic gradients and effects without a cell form

CSS `filter` colour functions are honoured as a per-subtree colour transform: a node's chain is
its own functions followed by every ancestor's, applied to its foreground, background, border,
gradient-stop and shadow colours (`brightness`, `contrast`, `grayscale`, `hue-rotate`, `invert`,
`opacity`, `saturate`, `sepia`, with the Filter Effects matrices on non-premultiplied sRGB,
clamped after each function). The terminal default colour and fully transparent colours are left
as authored. `conic-gradient()` (centred; `from <angle>`; angle or percentage stops) is sampled
per cell (a cell is two pixels tall for the angle) and per pixel on the graphics route.

| CSS                                    | Decision                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------------- |
| `filter: blur()`, `drop-shadow()`      | Route-limited: `SYTUI_STYLE_ROUTE_LIMITED`; the colour functions beside them still apply.     |
| `backdrop-filter` (`backdrop-blur-*`)  | Route-limited: `SYTUI_STYLE_ROUTE_LIMITED` (cells have no pixels behind the element).         |
| `mix-blend-mode` (other than `normal`) | Route-limited: `SYTUI_STYLE_ROUTE_LIMITED`.                                                   |
| `text-shadow` (other than `none`)      | Route-limited: `SYTUI_STYLE_ROUTE_LIMITED` (no sub-cell glyph offsets).                       |
| `isolation`                            | Accepted with no cell effect; its only observable effect is blending, which is route-limited. |
| off-centre `conic-gradient(at …)`      | Not retained (`SYTUI_STYLE_NOT_RETAINED`), as for radial gradients.                           |

Route-limited rows are never counted as passing in the probe matrix.

`PaintColor.palette` optionally records `Default`, `Ansi16(index)`, or
`Ansi256(index)` alongside RGBA. Named palette entries retain terminal palette
identity for fills/borders while their RGB is unchanged by compositing; pixel
rendering still uses their resolved RGB. Border nodes also carry `ascii_lines`.

A declared border color `default` with positive width draws terminal-foreground
lines (wider edges use reverse-video blanks). This keeps authored borders
visible when `NO_COLOR` resolves colors to default. A border color without a
width is the one-pixel ring the graphics route paints on a rounded box; the
cell route draws it as a one-cell rounded line in the padding cell of each side
that has padding, so it never covers content, and reserves no layout cell. On a
square box the sub-cell edge is unpainted on both routes. Width alone without a
declared border color does not invent paint; `transparent` and `inherit` do not
paint an edge. An explicit `background: default` is alpha-zero paint and does
not clear a cell underlay.

### Wrapped text windows

Word-first wrapping, grapheme-safe splitting and cell widths belong to the Rust
engine (`line_layout`); TypeScript holds no wrapping or width policy. Wrapped
text reaches JavaScript only as a bounded **wrap window**: the rows of one text
for `[firstRow, firstRow + rowLimit)` plus the scalar total row count.

- `wrap_window` and `wrap_row_count` (engine) scan the admitted text once (at
  most 65,536 UTF-8 bytes, 32,768 columns) and materialize only the requested
  rows, at most 1,024 per query (viewport plus overscan). Each row carries the
  display text (tabs expanded at the row's actual column) and its original-source
  range as UTF-8 byte and UTF-16 code-unit offsets; a mandatory line terminator
  is never part of a row, so continuation rows map back to the original text
  without gutters.
- The Node-API addon exports both as pure functions (`wrapWindow`,
  `wrapRowCount`). They read no session, frame, input or selection authority and
  retain nothing.
- `@sytui/host-node` wraps the exports in a validated shim
  (`nativeTextWrapProvider`): requests are admitted before any string crosses
  the boundary (well-formed Unicode, byte and column limits) and every result is
  re-checked against the request. `loadNativeTextWrap()` returns it, or
  `undefined` when no usable artifact exists.
- Hosts put the provider in `RenderContext.textWrap` (viewport resolution and
  source renders). `@sytui/ui` never imports the host: `RichTextBlocks` and
  Markdown take the provider from the viewport render context, project the
  returned source ranges onto styled spans, and fail closed with
  `TextWrapUnavailableError` when none was supplied. Markdown row accounting
  takes it as the `textWrap` option of its row-window functions.
- A long Markdown paragraph materializes only the rows of the rendered window
  plus 32 rows of overscan; spacers keep its full height so scroll offsets stay
  exact.

A space that would overflow a row hangs at that row's end (taking no extra
column) instead of opening a blank row. A text over 65,536 UTF-8 bytes is
refused, never truncated. Parity for the C,
Go and Python bindings is not implied by the Node-API surface.

#### Viewport factories resolve at their placed width

A viewport factory (`createViewportElement`: Markdown, `RichTextBlocks`,
`Grid`, `Table`, ...) receives
`RenderContext.viewport.columns` equal to the **content width Rust layout
placed for its element**, not the frame width. TypeScript never estimates that
width, so `className` widths, borders, padding, margins and flex shrink all
count:

1. The renderer resolves every factory at the frame width (or its last placed width).
2. A headless native layout probe (`NativeLayoutProbe`, `@sytui/host-node`)
   commits the tree to its own session and returns each factory
   element's `content_rect.width` from the applied geometry.
3. Each factory whose width differs is resolved again at that width; factories
   nested in its output inherit it.

The passes stop when no width changes or after two re-resolutions, and a tree
without viewport factories never reaches the probe. Contract change: a
factory in a container narrower than the frame (a Markdown pane beside a
sidebar) now sees the container's columns, so any responsive threshold it
applies uses that width; `viewport.rows` stays the frame height. Primitive
`responsive` props and the scene surface still use the frame width.

The hosts opt in by setting `RenderContext.measureLayout`: `sytui` injects it
into every frame context and into its render root, and `@sytui/testing` passes
it when resolving. `resolveViewportTree` settles whenever it is present.

Each pass asks layout twice: with every factory's real output, and with that
output replaced by an empty box that keeps only its own `style` and
`className`. Content can only widen a placement, so the larger answer is used:
the box answer frees a factory from the width its own text asks for, and the
content answer keeps a content-sized container from collapsing around an empty
box. Factories nested inside a factory's output inherit its width. An
`auto`-width flex item that Rust sizes to its content (for example `grow` on an
auto-basis item) reports its content width, so the factory keeps the frame
width and may clip; give the container a percent or fraction width (`w-full`,
`fraction(1)`) so layout has a width to report. A factory may be resolved
several times per frame (once per settle pass); a factory whose
placed width equals the frame width runs once.

### Why Kitty builds pixel paint and cell paint

The graphics route retains device-pixel paint for raster planning. On a
render-cache miss it also builds transient cell-coordinate paint for the cell
layer. Bounds and clips come from different geometries; lengths use identity
cell scaling versus device-pixel scaling; implicit border widths differ.
Inferring cells from pixel paint would reintroduce sub-cell border/radius
heuristics. Native text sources are already shared between the builds.

Pixel paint plus actual graphics coverage identifies raster-owned source
orders so cells do not cover those surfaces. If graphics planning falls back
to cells, the engine builds the complete cell layer instead.

### Raster groups are content-addressed

Each raster group is identified before any pixel work by a 128-bit hash of its
paint subtree, taken relative to the group's own origin, plus the device scale
(cell size). Traversal order, stacking order and node handles are not part of
the identity, and neither is any RGBA byte. The hash is also the group's
`PaintResourceRef`, so a card that moves, scrolls, is reordered or returns after
other content keeps its resource and the terminal re-places it instead of
receiving it again.

Direct paint (shadows, gradients, rounded fills) is grouped per owning stacking
context, but a group never spans another surface in painter order: when a
promoted context or a group of another owner lies between two entries of the
same owner, the walk in painter order starts a new group. Each surface then
stacks where its first node paints, so a later shadow is not drawn below an
earlier surface that precedes it. A translucent owner stays one group because
its opacity composites as a whole.

An engine-owned LRU cache (32 MiB, 512 groups) maps identities to rasterized
pixels. Only groups missing from the cache are rasterized: promoted text
contexts one after another (they share the engine's font state), rich groups on
at most four worker threads. Damage is derived from placement and resource
identity, never from pixel comparison.

Rectangular clips above a group are not painted into its pixels; the placement's
visible destination crops them, which is what lets a scrolled group keep its
identity. Rounded and chain clips still shape the pixels and are part of the
identity. `Engine::raster_cache_stats()` reports hits, rasters, evictions and
residency. Resource lifetime on the terminal (admission, quota, eviction) is
owned solely by the Kitty bridge.

### Rich media and cell fallback

Rust owns rich media; TypeScript only forwards host properties
(`packages/sytui-jsx/src/cell-fallback.ts` marks the container, `host-values.ts`
forwards `Uint8Array` as byte properties). Names live in
`crates/sytui-engine/src/rich_media.rs`.

| Property                                                 | Meaning                                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `image.source` (bytes), `image.alt`                      | PNG or JPEG bytes and the cell summary (default `Image`).                                                                |
| `image.fit`, `image.crop`                                | Fit mode; crop is four little-endian `u32` (x, y, width, height) in source pixels, applied before fit. Bad crop ignored. |
| `canvas.paths` (bytes), `canvas.alt`                     | `paint::canvas_path` v1 payload (fixed point, 1/256 logical px) and its cell summary. Invalid payloads paint nothing.    |
| `icon.name`, `icon.label`, `icon.glyph`, `icon.nerdFont` | One of 27 original stroke icons on a 24x24 grid, fitted to the centered square of the content box.                       |
| `cellFallback` (bool, on a direct child View)            | Author-supplied cell subtree for the parent's rich content.                                                              |

A property that is absent, invalid, or undecodable never fails the commit. The
node keeps its reserved box and degrades to cells; `Engine::rich_media_diagnostics()`
reports `SYTUI_IMAGE_DECODE_FAILED`, `SYTUI_CANVAS_PATHS_INVALID`, and
`SYTUI_ICON_UNKNOWN` on demand without touching layout or frame state.

**Byte-property cap.** Binary properties have their own wire budgets, apart from
the 64 KiB text budget: `MAX_MEDIA_BYTES` (1 MiB) per property and
`MAX_MEDIA_BATCH_BYTES` (2 MiB) across one mutation batch, inside a 3 MiB
`MAX_BATCH_BYTES`. A retained tree holds at most `MAX_RETAINED_MEDIA_BYTES`
(32 MiB) of binary properties across all nodes. Larger sources are rejected at
the boundary, not truncated. Native wire revision 0.14 records the limits.

**Fallback containers.** A fallback is a single direct View child per parent; it
cannot nest or contain an overlay. Layout treats it as an overlay-style fill of
the parent's content box: it does not affect siblings, the parent's size, or
scroll extent. The whole subtree is display-only: it never receives hits or
native focus, and `replace_hit_regions` drops regions that target it.

**Paint routing.** Pixel paint never contains the fallback subtree. The cell
layer hides it only when the graphics layer actually draws the replaced content:
the parent itself or any rich-media node under that parent (outside the
fallback) has raster coverage. If graphics are unavailable, unsupported, or
refused by budget, cells show the fallback and no rich content. Cell-only
commits (no pixel geometry) skip every non-fallback descendant of the parent.
Rich nodes with a fallback emit no cell summary (`alt` is replaced by the
fallback). Layout and hit geometry are identical on both routes.

**Image path.** The retained producer decodes through a content-addressed,
byte-bounded `ImageCache` (32 MiB, 128 entries) shared across transactional
state clones; diagnostics use the same cache. The cell-route paint is a
placeholder `PaintNode::Image` with only `alt`; the pixel route carries the
shared decoded RGBA and the fitted destination/source rects. Identical
sources share one resource, and Kitty uploads it once per content address
(see below). `PaintNode::Image` and `PaintNode::Path` both carry an optional
`alt` that cells paint as a summary in the reserved box when no raster owns it.

**Icon cell degradation order.** Author `cellFallback` subtree, then a single
one- or two-cell `icon.glyph` when `icon.nerdFont` is true and it fits the
content width, then `icon.label` (ASCII, at most 128 characters), then
`[icon-name]`.

**Undrawable paths stay on cells.** A `Path` is raster-owned only if it has a
fill, or a stroke of positive width, whose color has alpha above zero. An icon
with no resolvable foreground (the terminal default) or a canvas whose shapes
all have transparent colors therefore claims no raster ownership: cells keep
the glyph, label, or summary, the same way promoted text with no color to
composite stays on cells. A canvas with at least one drawable shape is promoted.

### Kitty transfer and residency

The terminal's `KittyFrameBridge` owns terminal image lifetime. It admits at
most 4 MiB of new decoded uploads per submitted frame, validates an aggregate
8 MiB framed-upload ceiling, and bounds decoded image residency to 16 MiB.
Already resident images consume no upload allowance. Visible resources precede
overscan; within each class newcomers and most-recently-used resources take
priority over older residency. Retirement deletes placements before images.

Deferred resources omit graphics placements while preserving capability
evidence. Before the cell layer is composed, the engine asks the terminal which
planned placements it will not show (`GraphicsDeferral`, answered by
`KittyFrameBridge::deferred_source_orders` without recording anything) and
paints those surfaces as complete cells instead of leaving the underlay blank.
The placement stays planned: the next frame that finds the image resident
drops the cell paint and places the image in the same envelope. A deferred
composite depends on the terminal's verdict, so it bypasses the render cache.
Deferred resources retry only when another frame supplies the plan; the bridge
does not schedule a retry. A working set larger than the quota can churn.
Missing visible resource generations remain validation errors, not budget
deferrals.

### Physical cursor proof

Positioned incremental repaint needs proof that the terminal honors absolute
cursor addressing. Kitty graphics evidence is one proof; on a direct or SSH
route the native terminal also asks for it directly. Its `CursorPositionProbe`
(`sytui-terminal`) writes `ESC 7`, a `CUP` to a challenge position that varies
with the session generation (never row one, never home), `CSI 6n`, and `ESC 8`.
Only a report naming exactly that position proves addressing: a terminal that
ignores `CUP` reports another position, a stale generation's reply is fenced by
the shared probe coordinator, and an unanswered query times out unproven. The
challenge runs first and alone, because the coordinator admits one probe at a
time, and it expires on a timer, so a terminal that never answers delays the
other probes by at most its 1.5 s deadline. Proof is bound to the route
generation: a host route rebind discards it and a resize keeps it. The
first commit after a proof transition is a complete repaint and later commits
are incremental. Multiplexer, Mosh, `SYTUI_RENDERER=cell`, `TERM=dumb`, and
headless routes are never probed. The host requests terminal input before the
first frame and the worker holds a commit that lacks cursor authority until the
in-flight challenge settles, so a late report admits the first commit; an
unanswered challenge expires at its deadline and the commit fails closed.

### Stalled terminals

Native-owned output never blocks the JavaScript thread on a terminal that stopped
draining. The worker writes frames through its own nonblocking descriptor with a
250 ms no-progress bound; a stalled write fails the run closed (`SYTUI_APP_FAILURE`)
within about two seconds, and a raw-mode Ctrl+C read while a write is pending
cancels it immediately. Mode-control writes (`?1049l`) are bounded the same way
(500 ms) and termios is restored with `TCSANOW` after flushing input, because
`TCSAFLUSH` waits for output to drain. Restoration bytes cannot reach a terminal
that is not reading, so a stalled terminal can be left in the alternate screen
or with mouse reporting enabled; termios is still restored and the process still
ends. `session.dispose()` reports the bounded restoration timeout as an error.
Host-owned stdio output (custom environment, input or output streams) writes
through Node's blocking TTY stream, so a stalled terminal blocks that process;
that route is outside this contract. PTY coverage:
`stalled-output-pty.test.mjs` and `native-mouse-restore-pty.test.mjs`.

### Native rendering module map

| Module                                               | Responsibility                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `tree/snapshot.rs`                                   | Frame admission, paint retention, render-cache selection, cell/pixel builds.                      |
| `retained_render`                                    | Post-layout paint construction and graphics-plan derivation.                                      |
| `paint`                                              | Bounded renderer-neutral nodes, colors, geometry, resources, native-text channels.                |
| `tree/native_text_cache.rs`                          | Shared per-node native text sources.                                                              |
| `frame_pipeline.rs`                                  | Committed snapshot, cell-layer selection, diff and ANSI finishing.                                |
| `frame_pipeline/cell_backend.rs`                     | Paint-tree walk, gradients, opacity and custom cell fallbacks.                                    |
| `frame_pipeline/cell_border.rs`                      | Paint-edge/ring conversion to border glyphs and fills.                                            |
| `frame_pipeline/cell_text.rs`                        | `CellSidecar`, shaped text, bounded overlay text planning.                                        |
| `raster_promotion`, `graphics_frame`, `text_raster`  | Raster ownership, graphics resources and native text rasterization.                               |
| `cell_lowering`                                      | Paint footprints / graphical classification used by raster promotion; test-only style conversion. |
| `sytui-terminal` `kitty/placement/frame_plan/bridge` | Upload admission, residency recency, placement and image retirement.                              |

## Commit, wake, and drain flow

One native frame follows this sequence:

1. A component or controller changes source state or requests an action. The
   TypeScript source scheduler coalesces invalidation and the TSX reconciler
   evaluates components and emits a bounded, revisioned mutation batch.
2. The facade admits that batch to a `NativeSession` with its scene and
   viewport witness. Admission is synchronous and bounded; it does not wait
   for native rendering.
3. The native worker applies the batch to the retained tree, solves layout,
   materializes Unicode-safe text cells, composes the frame, and queues framed
   output and completion evidence in bounded native queues. If output can have
   partially progressed, the session marks the output desynchronized and
   preserves a recovery barrier before publishing later incremental output.
4. A transition from an empty ready queue to a non-empty ready queue invokes
   the payload-free wake handler. A linked full-frame recovery commit may also
   rearm the wake while that barrier is active. The wake is a scheduling hint,
   not the event payload and not proof that a particular event is still
   available.
5. The TypeScript host schedules a bounded drain, reads completed commit
   evidence and framed output, and sends bytes through the host's serialized
   physical writer. Draining is ordered and may be repeated until the ready
   queue is empty. Incremental commits remain fenced until a linked full-frame
   recovery commit has restored output authority.
6. Terminal input, resize, signals, and composition are admitted through the
   native session. The host drains revisioned semantic records and input
   provenance in order and routes them to the TypeScript interaction host and
   action handlers. A resulting state change starts the next cycle.

Retained overlay projection identifies the native overlay root and its final
origin explicitly, without caching descendant rectangles in the binding.
Nested origins use the presented anchor or owner position. Explicit relative
placement takes precedence over anchoring; cyclic active placement dependencies
are rejected before publication.
Overlay roots use viewport sizing and do not consume parent flow or scroll extent. Rust
preserves each descendant's content box, scroll extent, offset and enabled axes,
and recomputes translated overflow clips through that root before viewport
clipping. Natural offscreen clipping is not reused after translation. Generic
authored rectangle overlays retain their independent geometry contract.
Natural geometry remains intact across two-pass admission and in the layout
cache. Only presented results suppress the original source placements, keeping
paint and hit testing on the projected entries without collapsing layout.

Overlay geometry probes and their motion frames cannot publish terminal output
or input authority. Motion is discarded while its matching overlay publication
is pending; the final overlay must pass layout and awaited interaction
cancellation before presentation. After publication, motion retains that scene's
overlay identity plan so synthetic native placements still resolve to their
semantic modal owners after the pending commit has been retired.

The native API exposes separate pending and ready counts so a host can avoid a
busy loop and can distinguish admitted work from completed work. Disposal
stops admission, drains or discards only according to the session contract,
restores terminal state, removes the wake handler, and releases the worker
before the public app is considered closed.

### Logical commits and native limits

One logical commit is a `SYC1` envelope of conforming wire batches that share
one transaction. The native session merges the batches and applies, lays out,
and presents the result once, so a multi-batch commit never produces an
intermediate frame. Three ceilings bound a session: at most 65,536 retained
nodes, a 16 MiB cap on a single envelope, and a 64 MiB native resident ceiling.
A commit that would exceed a ceiling is rejected with a typed error rather than
partially applied.

### Delta transport at the host-native boundary

Native slice 0.17 declares two delta transports in its `deltaContract`; the mutation
and event byte formats do not change. A commit context may carry `delta`: native
keeps the target-binding and style-state sets of the last admitted context under a
serial, and a context with a matching `baseSerial` carries only upserts plus removed
keys, so a text-only commit sends almost nothing. A mismatched serial, an unknown
removal or an over-limit merge rejects the commit, and the host then resends complete
sets. In the other direction the applied-event drain sends geometry as a delta against
the geometry last delivered to the host (changed placements and hit regions plus the
removed native keys); the host assembles it and falls back to a complete snapshot
whenever it has no trusted baseline.

### Direct native load

`@sytui/host-node` loads the packaged `sytui-napi` addon directly. Before the
loader calls `process.dlopen`, it hashes the artifact with SHA-256 and compares
the digest with the published checksum; a mismatch throws
`SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED` and the addon is never loaded.

### Diagnostic logging

Setting `SYTUI_LOG` enables structured logging from the native session. Records
are written as JSON Lines (one JSON object per line), so they can be filtered
with ordinary line-oriented tools and never share the physical terminal output
stream.

## Adding a change

Start from a clean checkout and inspect the owner row before editing. For work
that will be integrated by a coordinator, use a real worktree and keep one
ticket and one write scope per branch:

```sh
git status --short --branch
git worktree add -b work/<topic> ../sytui-<topic> dev
cd ../sytui-<topic>
```

Make the smallest change in the owning package or crate, add a deterministic
focused test, and run the narrowest owner check. Before handoff, run the
repository gates, commit only the intended files, and leave the worktree
clean:

```sh
npm run check
npm run check:rust
git diff --check
git status --short --branch
git add <owned-files>
git commit -m "<type>(<scope>): <imperative summary>"
```

The coordinator rebases a prepared branch onto the current integrated `dev`,
runs the gates again on that exact snapshot, and merges in dependency order.
Do not stage another worker's files, rewrite an unowned change, push, publish,
or treat a green isolated check as permission to bypass a declared gate.

## Canonical validation

Run `npm ci` once for a clean dependency installation. The commands below are
the canonical checks; package-local checks are for iteration and do not replace
the full gate.

| Command                                                   | Covers                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `npm run check`                                           | TypeScript build, strict typecheck, denied-warning lint, format check, tests, and package checks |
| `npm run check:rust`                                      | Rust formatting, locked workspace check, Clippy, tests, and locked metadata                      |
| `npm run pack`                                            | Package metadata and packed-consumer checks exposed by each workspace                            |
| `npm --workspace=@sytui/host-node run runtime:smoke:node` | Packed native host smoke under Node                                                              |
| `npm --workspace=@sytui/host-node run runtime:smoke:bun`  | Packed native host smoke under Bun                                                               |
| `npm --workspace=@example/sytui-showcase run check`       | Showcase build, tests, lint, format, and packed install                                          |
| `npm --workspace=@example/sytui-agent-console run check`  | Agent Console consumer and packed install checks                                                 |
| `npm --workspace=@example/sytui-pty-smoke run check`      | POSIX PTY example and packed install checks                                                      |

For a release-bound branch, rebase first and rerun the complete aggregate
command before handoff:

```sh
git rebase dev && npm run check && npm run check:rust && npm run pack:check --workspaces --if-present
```

See [Contributing](../CONTRIBUTING.md) for the short checklist and
[CI](../.forgejo/workflows/ci.yml) for the machine-run gate definitions.

## Official Tailwind record contract

The versioned boundary is [`sytui.tailwind.records` revision 0.4](../spec/sytui/tailwind-records.json).
TypeScript's `tailwind/contract.ts` encodes and validates the same fixed-field
`SYTP` packets that Rust's `style_css::contract` decodes without serde.
Registered programs attach to native nodes and share native declaration lowering and diagnostics.

### Records and conditions

Each immutable, session-local `programId` identifies one candidate rule branch:
`{programId, origin, candidate, declarations, conditions, subject, filter, customPropertyDefaults, source}`.
A candidate can therefore own multiple programs when its rules have different
conditions. Declarations retain CSS property/value text, importance, full CSS
layer name, specificity tuple, and official emitted rule order. Their array order
preserves within-rule source order. Class-string order is not cascade priority.
Class programs, including conditional classes, use the Class application origin, not State.
Intrinsic `style` objects use Inline origin, above Class at equal importance; important classes
still beat normal inline declarations, while important inline beats important classes.

The direct React host serializes flat style objects as declaration data: camelCase becomes
kebab-case, nonzero numeric lengths get `px`, React DOM unitless properties keep their numbers,
and CSS custom properties preserve their spelling and values. Each declaration registers an
inline program, sharing the node's variable environment, theme scope and native lowering with
classes. Updates detach and retire unreferenced inline programs; unsupported keys use the same
`sytui.style.unsupported` diagnostic with owner attribution. Nested legacy `StylePatch` objects
belong only to the legacy renderer and catalogue bridge.

Conditions preserve nested AND/OR/NOT, local state, ARIA/data presence/equality/
token inclusion, named or unnamed group ancestors/preceding peer siblings, unmarked
ancestors/children/descendants (`in-focus:`, `has-[...]:`), viewport media, named container bounds, and raw `@supports` queries. Empty AND is
true; empty OR is false. Empty relationship/container names mean unnamed.
A program's `subject` selects what its declarations style: the attached node (`self`) or
each child/descendant of it that satisfies `filter` (`space-x-*`, `divide-*`, `*:`, `**:`); the
`conditions` are always read at the attached node. A targeted node cascades inherited programs
with its own by specificity and official rule order.
Unknown evidence is inactive; unsupported conditions must diagnose, never become
unconditional. `supports` is necessary to preserve the official gradient
compiler's nested feature queries; native lowering decides support.

Viewport breakpoints are sm=40, md=48, lg=64, xl=80, 2xl=96 columns.
Container `@md` is 28 columns. Query rem units use the fixed 16px design scale
(one rem becomes one query column), not measured glyph dimensions. Minimum
bounds are inclusive and maximum bounds exclusive; a container maximum of
`0xffffffff` means unbounded. Lengths instead use D-05 axis-specific measured
cell geometry, fallback 8x16, with final signed half-away-from-zero rounding and
a one-cell minimum for nonzero lengths. Percentages use the containing content
box without another pixel conversion.

`customPropertyDefaults` preserves both theme tokens and Tailwind `@property`
initial values/inheritance; absent initial values remain CSS `initial`. Rust
resolves variables late, including shared `--tw-*` composition. Source compiler,
stylesheet identity and original selector remain available for diagnostics.

Packets are at most 256 KiB; each UTF-8 string at most 8 KiB; declarations and
defaults at most 256 each; conditions at most 128 nodes, depth 16 (root=1), and
32 children per boolean node. IDs are nonzero u32, specificity components u16,
and rule order u32. The manifest specifies exact field order and error codes.
Both sides reject malformed strings, NUL, unknown tags/enums, duplicate defaults,
incompatible revisions, trailing bytes, and excessive resources. These format
limits do not replace semantic lowerability or shared resident-budget admission.

### Ordered registration, attachment and retirement

Use new **SYC1 mutation operations**, not separate N-API calls: registration and
attachment must share the existing ordered atomic commit/rollback boundary.
Native slice 0.16 carries them as tags 22-26 (`register-programs`, `attach-programs`,
`retire-programs`, `set-theme-scope`, `remove-theme-scope`); the engine's `ProgramStore`
applies them inside the batch candidate, so any failure rolls every program,
attachment and scope change back. Session capability advertisement belongs to the
subsequent transport cutover.

- `register-programs {programs}` registers at most 256 rule programs. Registering an
  identity again replaces its record (D-27): attached nodes are marked dirty and an
  identical packet is a no-op.
- `attach-programs {handle, programIds, themeScopeId}` replaces the complete
  attached set, using the existing generation-checked host handle. An empty list
  detaches; theme scope 0 is the session root. Duplicate/unknown IDs, unknown scopes
  and stale handles refuse. Register before attach in the same transaction.
- `retire-programs {programIds}` releases inactive registry entries. Unknown,
  duplicate or still-attached IDs refuse. Detach/delete releases references.
- `set-theme-scope {scopeId, parentScopeId, variables}` creates or replaces a scope's
  complete variable map (scope 0 is the root); `remove-theme-scope {scopeId}` removes a
  leaf scope no node is attached with. Changing a scope marks the nodes attached under
  it dirty. Evaluation reads `ProgramStore::attached`, `scope_of` and drains
  `take_dirty`.

Validate and reserve the full logical transaction before publishing any part.
Use existing batch fragmentation and shared resident accounting; never evict
live attachments. Session recreation requires re-registration before attachment.
State, resize and theme-value changes do not recompile or retransmit programs.

`ThemeProvider` from `sytui` renders a transparent `theme-scope` host, not a native
layout node. Its `theme` prop accepts a CSS custom-property map or `@theme` CSS;
nested scopes inherit tokens. The direct root supplies `ThemeScopeHostContext`
and forwards updates/removals to its native mutation queue. Updating theme values
keeps the scope, native handles, React state and focus intact.

The optional `mode="dark" | "light"` writes the reserved scope variable
`--sytui-color-scheme`. Native condition evaluation reads the nearest inherited
value before the root dark preference. Token-only nested providers inherit mode;
an explicit light provider overrides a dark parent. Scope reads participate in
normal invalidation, including when a mode override is removed. Applications
should use `mode`, rather than authoring the reserved variable themselves.
The legacy immutable compiler helper is `createThemeCompiler`/`ThemeCompiler`;
it is separate from the React provider.

### Retained display, grid and text fields

The manifest's `retainedFields` table is the lowering/layout agreement. New
`PropertyValue::Text` keys use kebab-case: `display`, `box-sizing`,
`grid-template-columns`, `grid-template-rows`, `grid-auto-columns`,
`grid-auto-rows`, `grid-auto-flow`, `grid-column-start`, `grid-column-end`,
`grid-row-start`, `grid-row-end`, `justify-items`, `justify-self`, `align-self`,
`align-content`, `text-wrap`, `white-space`, `overflow-wrap`, and `word-break`.
The table freezes each enum or bounded track/placement grammar and its meaning.
Existing flex, sizing, gap, spacing, overflow and truncation keys are reused.
Only native lowering produces canonical track/placement syntax. Unresolved
expressions remain native until layout; JS does not quantize CSS to cells.

`display:none` suppresses subtree layout, paint and hit testing without deleting
React/native identity. Grid supports bounded repeat/minmax/fr/auto/fixed/percent
tracks, implicit track cycles, 1-based signed lines, spans and dense placement.
Text policies must affect both measurement and paint; unsupported balance/pretty
approximations require a diagnostic. Freezing these keys does not claim that the
execution slices already consume them.

### Reproducible contract examples

`packages/sytui/test/fixtures/tailwind-records/*.json` contains 31 representative
candidates from official `tailwindcss@4.3.5`, including raw cumulative CSS,
structured records and encoded packet hex. Regenerate with:

```sh
node --import tsx scripts/legacy/generate-tailwind-records.mjs
```

The finite fixture generator uses PostCSS's AST, explicit reviewed selector
conditions/specificity and fail-closed at-rule handling. It is not the runtime
compiler. Tailwind and PostCSS are development dependencies until the compiler
slice introduces runtime use. TypeScript re-encodes and decodes every fixture;
Rust compares every decoded field to the JSON record. Rust's JSON dependency is
test-only; production decoding borrows UTF-8 strings directly from bounded packets.
