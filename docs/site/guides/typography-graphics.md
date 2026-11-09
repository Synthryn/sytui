# Typography, graphics, and cell fallbacks

Keep essential text, labels, and values readable without graphics. Authored
font intent, component admission, native paint, and terminal image residency
are separate contracts; accepting a utility is not proof of pixel output.

## Author typography

[`Text`](../reference/components/text.md) accepts `weight`, `family`, `size`,
and `italic`. With project-level `jsxImportSource: "@sytui/react"`:

```tsx
import { Text } from "@sytui/react";

<Text weight="semibold" family="mono" size="2xl" italic>
  Build summary
</Text>;
```

The equivalent utility vocabulary is bounded:

| Intent | Accepted values                                                                                                                                                  | Current cell output                                        |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Weight | `font-thin`, `font-extralight`, `font-light`, `font-normal`, `font-medium`, `font-semibold`, `font-bold`, `font-extrabold`, `font-black` (100–900); `bold` = 700 | Weight 600 or greater adds bold; lighter weights clear it. |
| Family | `font-sans`, `font-mono`; native style property `font-family` also accepts a bounded name                                                                        | Uses the terminal's font, not the bundled font.            |
| Size   | `text-xs` through `text-xl` = 1; `text-2xl` through `text-9xl` = 2–9 whole-cell scale values                                                                     | Text stays 1×; font size does not enlarge layout geometry. |
| Style  | `italic`, `not-italic`                                                                                                                                           | Adds or clears terminal italic emphasis.                   |

`Text.weight` accepts integers 100–900 or named weights (`thin` through
`black`, including `normal` and `bold`); `Text.family` is `sans` or `mono`,
and `Text.size` is `xs` through `9xl`. These props emit typography utilities.
They do not set the terminal font or promise browser font metrics. Arbitrary
CSS lengths, `font-serif`, `text-10xl`, `font-feature-settings`, and
`font-variant` are not supported authoring shortcuts. Consult the
[generated compatibility reference](../reference/tailwind-compatibility.md)
for each spelling.

### Native `text_raster` pipeline and its boundary

The Rust engine exposes a separate `text_raster` API:

1. `FontSystem` resolves bundled Inter, JetBrains Mono, Noto Sans SC subset,
   and Noto Sans Arabic faces, with per-grapheme fallback. User font files or
   directories can be added; system font discovery is explicitly enabled,
   not automatic in `FontSystem::new()`.
2. `FontSystem::shape` uses `harfrust` with source-byte cluster maps. Variable
   faces support weights 100–900; bundled sans and mono include italic faces.
3. `GlyphAtlas` caches glyph coverage under a byte-budgeted LRU policy;
   `rasterize` composes premultiplied RGBA at the requested device scale.
4. `ShapedText` maps carets, selection ranges, copying, and search spans to
   source graphemes rather than recovering text from pixels.

This is a native shaping/raster API, **not yet an automatic `Text` rendering
route**: the retained renderer and frame pipeline do not call it. Accepted
font family, weight, and size intent is retained, but does not currently
promote authored text into bundled-font graphics. Do not claim rasterized
text coverage for opacity, rounded clips, or transforms merely because this
module exists. Native-text promotion remains subject to the renderer's
admission/refusal rules.

The raster API shapes single lines; layout owns wrapping. Mixed-direction
lines are reordered with the Unicode Bidirectional Algorithm, and caret,
selection and search still map to logical source offsets (a selection that
crosses a direction change covers separate visual spans). Color emoji render in
their own colors from the bundled Noto Color Emoji subset (about 140 common
emoji; the text alpha is their opacity) or, for any other emoji, from a system
face with `COLR` v0/v1, `sbix` or `CBDT` color glyphs when system fonts are
enabled; sweep gradients paint as their first color stop. Regular-only fallback
faces do not synthesize bold or italic. The bundled CJK font is a
subset; unrepresented glyphs need an explicitly loaded fallback or become
missing glyphs.

## Image and Avatar

[`Image`](../reference/components/image.md) is the canonical image component.
It reserves explicit terminal-cell `bounds` and requires meaningful `alt`
text. `cellFallback` is a string and defaults to `alt`:

```tsx
import { Image } from "@sytui/react";

<Image
  alt="Build timing preview"
  bounds={{ columns: 24, rows: 4 }}
  cellFallback="Build completed in 12 seconds"
/>;
```

Without a valid source, host-supplied image capability, current generation,
and a matching active host lease, this renders bounded, sanitized fallback
text. `forceCell` or `profile="cell"` selects cells even with a lease.
`loading` and `error` use their corresponding placeholder labels. The UI
component neither decodes image files nor emits terminal protocol bytes.
Use the [retained image routing recipe](opentui-migration.md#retained-image-routing)
for source admission and cell fallback. `fit` and `crop` carry intent to the host;
they are not a browser image decoder.

[`Avatar`](../reference/components/avatar.md) delegates its image route to
`Image`. Its `initials`/`fallback` identity text becomes the image's
`cellFallback`; keep identity and status understandable without a photograph
or color. Avatar's `fallback` prop remains its own API; Image uses
`cellFallback`. `size` is the avatar's height in rows and its width is twice
that, so the avatar is square (or round, from size 3) in pixels rather than a
tall ellipse.

## Canvas and Icon

[`Canvas`](../reference/components/canvas.md) draws declarative vector `shapes`
in logical pixels (16 per cell height, relative to the canvas' top-left). A
shape's `path` is a command array (`["M", x, y]`, `["L", x, y]`,
`["Q", cx, cy, x, y]`, `["C", c1x, c1y, c2x, c2y, x, y]`, `["Z"]`) or SVG path
data limited to absolute, uppercase `M L Q C Z`; relative commands, arcs and
`H`/`V`/`S`/`T` are rejected. Colors are `#rgb`, `#rgba`, `#rrggbb`,
`#rrggbbaa`, `rgb()`, `rgba()` (alpha 0-1) or `{ red, green, blue, alpha? }`;
named, ANSI and theme colors are not accepted. Payloads are limited to 1 MiB.
`alt` is the accessible name and the cell summary unless `cellFallback`
supplies an element subtree.

[`Icon`](../reference/components/icon.md) paints a bundled stroke icon with the
node's text color, so `className="text-green-500"` colors it. The engine owns
the name set (`crates/sytui-engine/src/icons.rs`): `check`, `close`, `plus`,
`minus`, `chevron-up|down|left|right`, `arrow-up|down|left|right`, `search`,
`menu`, `info`, `warning`, `error`, `star`, `heart`, `folder`, `file`, `copy`,
`trash`, `settings`, `play`, `pause`, `user`. Unknown names reserve the same box
and show the label. `size` is the height in rows (the box is two cells wide per
row). On cell routes the precedence is `cellFallback`, then `glyph` when
`nerdFont` is true, then the ASCII `label` (default `[name]`).

```tsx
import { Canvas, Icon } from "@sytui/react";

<Canvas
  width={4}
  height={2}
  alt="Blue square"
  shapes={[{ path: "M 0 0 L 24 0 L 24 24 L 0 24 Z", fill: "#3b82f6" }]}
/>;
<Icon name="check" label="ok" className="text-green-500" />;
```

## Chart cell subtrees

[`Chart`](../reference/components/chart.md) accepts a `UIElement` or readonly
array of elements as `cellFallback`, rather than Image's string:

```tsx
import { Chart, Text } from "@sytui/react";

<Chart
  points={[{ id: "build", label: "Build", value: 12 }]}
  profile="paint"
  cellFallback={<Text>Build: 12 seconds</Text>}
/>;
```

A non-empty authored subtree replaces generated chart rows whenever the cell
route is taken: always with `profile="cell"` or no vector profile, and under
`profile="paint"|"auto"` whenever graphics does not own the chart. Omitting `cellFallback` (or supplying an empty
array) keeps generated rows; non-element values are rejected. The slot uses
the chart's existing layout contract: it does not add a general native
fallback-subtree protocol or reserve extra layout space automatically.

## Degradation is explicit

The cell backend consumes the frame's paint tree plus text-layout data. Its
approximations are not browser rendering:

| Rich intent             | Cell route                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rounded border          | Rounded corner glyphs (`╭╮╰╯`), or ASCII approximations; rounded masks do not clip cell content.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Border edges            | One-cell line glyphs or solid wider edges. Declared `default` border color with width uses terminal foreground; width alone does not invent a color.                                                                                                                                                                                                                                                                                                                                                                             |
| Shadows                 | Cell approximation: offset and spread are whole cells (D-05, a non-zero length is at least one cell; spread uses the row size), blur and corner radii are dropped. An outer shadow is the box moved by the offset and grown by the spread, minus the box, composited over the backdrop at no less than 25% alpha so it survives 256-colour quantisation; an inset shadow is the strip inside the box edge that the offset uncovers. A ring (`ring-*`) is a spread-only shadow. Only the first visible `box-shadow` layer paints. |
| Linear/radial gradients | Sampled per-cell backgrounds, then reduced by the terminal color encoder.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Group opacity           | Composited against a known opaque backdrop. Over an unknown terminal-default backdrop the content shows unfaded and the frame carries a non-fatal `SYTUI_STYLE_UNSUPPORTED_PROPERTY` warning (never an error); monochrome shows content unblended.                                                                                                                                                                                                                                                                               |
| Custom paint            | Authored solid/text cell fallback, or a bounded semantic `label[: value]` summary when marked unsupported.                                                                                                                                                                                                                                                                                                                                                                                                                       |

Keep summaries useful at narrow widths and under `NO_COLOR`. A rich route
must not be inferred from a terminal name or `$TERM`; see the
[terminal model](../concepts/terminal-model.md) and
[route qualification matrix](../support/terminal-routes.md).

## Kitty uploads and residency

After route-scoped graphics and geometry evidence admits Kitty output, the
terminal bridge owns image uploads, placements, and retirement:

- New decoded RGBA upload work is limited to **4 MiB per submitted frame**.
  Already-resident resources cost no new upload allowance.
- Aggregate framed upload bytes have an **8 MiB ceiling**, also subject to
  the caller's encoded-output limit. This is a transfer ceiling, not a
  promise that every over-limit plan will be split automatically.
- Decoded image residency is capped at **16 MiB**, with an additional image
  count limit. Visible resources take priority over overscan; within a
  priority class newcomers are considered first, then most recently used
  resources. Older overscan resources are evicted first.
- Retirement removes placements before freeing terminal images. Moving a
  placement can reuse its resident upload; an unchanged plan and unchanged
  cell bytes emit no graphics bytes.
- Resources beyond decoded upload allowance or residency capacity are
  omitted from that frame's graphics. The bridge preserves supplied cell
  bytes and retries deferred resources only when a later submitted frame
  supplies the plan; it does not schedule that frame itself.
- Compression follows capability evidence; the bridge does not assume zlib
  support from the emulator name.

Budget deferral does not invalidate capability evidence. Missing resource
versions are validation errors, not deferred work. A working set over the
quota can churn and leave resources on supplied cells. In particular, the
bridge cannot reconstruct complete rich-content fallbacks from graphics
underlay cells: preserved cell bytes are **not proof of a complete visual
fallback for every deferred placement**.

Physical pixel receipts remain **pending** (Screen Recording permission is
required). The physical SSH qualification row is also **pending** (SSH key
authentication is required). Protocol tests and generated bytes do not
substitute for either receipt.
