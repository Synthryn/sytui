# @sytui/core

Owns framework-neutral semantic admission and immutable values. It may depend
inward on `@sytui/spec`; it never owns a TTY, framework lifecycle, or terminal
byte encoder.

`SemanticHost` validates and canonicalizes a complete `SceneSnapshot`, checks
session generation and base revision, and publishes an immutable committed
revision only after every check succeeds. A rejected candidate returns a typed
redacted error and leaves the previous state and invalidation epoch unchanged.
Native hosts own retained tree state, rendering, terminal output, and recovery.

`AccessibilityBridge` is an optional, versioned projection of the Rust-owned
`accessibility:0.5` semantic contract. It validates fresh actions and resync
messages without owning input, rendering, scheduling, PTY, SSH, or a native
accessibility API. Its role/name/state metadata is useful to cooperating hosts
and textual tests; it is not a UIAutomation, AT-SPI, AccessKit, or screen-reader
bridge. Raster-promoted text keeps its semantic source and copy/search channels
alongside the pixels.

## Bounded virtual lists

`VirtualList` materializes only the visible fixed-height rows plus bounded
overscan. It is headless and keyed, so application state stays in the source
while a native host or framework adapter consumes the materialized window:

```ts
import { VirtualList } from "@sytui/core";

const list = new VirtualList({
  source: {
    count: 10_000,
    getKey: (index) => `row-${index}`,
    getItem: (index) => `item ${index}`,
  },
  viewport: { columns: 80, rows: 24 },
});
const result = list.materialize();
```

The source, viewport, overscan, row height, keys, and materialized capacity are
bounded before rows are exposed. Scroll, resize, source updates, and explicit
invalidation return typed results and monotonic window revisions.

## Typed themes

Use `defineTheme` to preserve literal token and glyph names, then bind the
canonical compiler with `createThemeProvider`:

```ts
import { DEFAULT_THEME, createThemeProvider, defineTheme } from "@sytui/core";

const theme = defineTheme({ ...DEFAULT_THEME, id: "app-theme" });
const provider = createThemeProvider(theme);
const result = provider.compile({
  utilities: `fg-${provider.token("accent")} bg-surface`,
});
```

`token` and `glyph` are assignable string references for style and semantic JSX
props. The helpers only provide authoring types and immutable theme values;
resolution and validation remain in the core style compiler.

Themes are cloned and recursively frozen at both helper boundaries. A provider
therefore owns an immutable snapshot even when its caller supplies a mutable
theme object; nested recipes, variants, predicates, and style patches cannot
change after construction.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.

## Bounded keymap authoring

`parseKeySequence` accepts the small human format used by command palettes and
legends (`ctrl+p`, `g g`, and `<leader> f`) and returns the same normalized
strokes used by the interaction router. `compileKeymap` validates every route,
conflict, command count, and binding count atomically before exposing a command
set:

```ts
import { compileKeymap, formatCanonicalKeySequence } from "@sytui/core";

const compiled = compileKeymap([
  {
    id: "palette.open",
    title: "open command palette",
    source: "application",
    keys: ["ctrl+p", "<leader> p"],
  },
]);
if (!compiled.ok) throw new Error(compiled.error.code);
const legend = compiled.value.inspection.legend;
```

`defineKeymap` is the ergonomic public entry point when the command set is a
stable application definition. `formatCanonicalKeySequence` can be used by a
palette or settings screen to show the normalized wire signature, display
label, and typed strokes before the route is registered:

```ts
const route = formatCanonicalKeySequence("mod+p");
// route.value.display === "Meta+P"
// route.value.signature === "meta+p"
```

For larger applications, the document form keeps layer ownership explicit. A
command without a `layer` field inherits the containing layer ID:

```ts
const compiled = compileKeymap({
  layers: [
    {
      id: "global",
      commands: [{ id: "help", title: "show help", source: "application", keys: "?" }],
    },
    {
      id: "editor",
      commands: [{ id: "save", title: "save file", source: "focused-component", keys: "ctrl+s" }],
    },
  ],
});
```

Use spaces or `>` between strokes (`ctrl+k ctrl+p` and `ctrl+k>ctrl+p` are
equivalent). Prefix overlaps are retained as deterministic diagnostics so a
leader chord can coexist with a shorter route; set
`prefixConflicts: "reject"` to make that an admission error. `formatKeySignature`
and `formatCommandConflict` turn inspection data into compact legend or help
text without exposing the internal wire spelling.

The compiler is deliberately not a programmable parser plug-in surface: route
syntax, precedence, conflict diagnostics, and resource limits remain owned by
the interaction kernel so keyboard, pointer, and adapter behavior cannot drift.

## Bounded motion authoring

`createMotionAuthoring` is a typed forwarder for the native Rust motion
compiler. Pass bounded `transitions`, `keyframes`, `animations`, and an
optional `policy` record; it does not parse utilities, read a clock, schedule
frames, or interpolate values. Node hosts provide the adapter through
`createNativeMotionAuthoring`.

To route class utilities through the same boundary, create a style compiler
with `motionAuthoring: createNativeMotionAuthoring()` (or another native
adapter). `transition-opacity duration-200 ease-out` is retained as a typed
artifact; without an adapter, motion utilities fail closed with a stable
diagnostic rather than pretending to be browser CSS.
