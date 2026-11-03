# @sytui/ui

Owns the replaceable SyTUI component library. The browser-familiar primitives
`Stack`, `Sidebar`, `Navbar`, `Panel`, `Text`, `Input`, `Focusable`, and `Button`
compose ordinary `@sytui/jsx` elements and remain replaceable by third-party
libraries.

The package root (`@sytui/ui`) also exports the operational `Dialog`, `Drawer`,
`ResponsiveShell`, `CompactActions`, `ScrollArea`, `List`, `Table`, `Tabs`,
`Editor`, state, legend, action, and controller APIs, plus the `UIChild` and
`UIKey` authoring
types. Host and JSX implementation modules are not re-exported from this
package.

Small applications can import a supported slice instead of the complete root:

```ts
import { Button, Stack, Text } from "@sytui/ui/primitives";
import { List, Table } from "@sytui/ui/collections";
import { CATALOGUE, getCatalogueContract } from "@sytui/ui/catalogue";
```

`primitives` contains foundational layout, controls, media, and styling APIs;
`collections` contains data and navigation surfaces; `catalogue` contains the
catalogue components and executable manifest. The root remains the complete
compatibility entrypoint. Package implementation paths are not supported; use
only the root or these documented subpaths. See the [packaging guide](docs/packaging.md)
for packed-consumer checks.

Text inside a declared primary action defaults to decorative chrome; ordinary
content remains selectable. Set `selectable: true` or `false` on `Text` to
override that default, including nested labels and custom parts. Slider glyphs
do not intercept pointer input or start renderer selection; its value label
remains ordinary copyable content.
Table and DataGrid data cells explicitly retain native text selection even when
their row also exposes a primary-pointer action.

Slider tracks and thumbs support both activation and dragging. Press arms the
gesture without invoking either command; a stationary click invokes the track
command on release, while motion invokes the drag command and captures the
pointer. A captured release or cancellation invokes the drag command once more.

The component catalogue adds controlled `AppShell`, `StatusBar`,
`CommandPalette`, `Breadcrumb`, `Tree`, `Chart`, and read-only `Inspector`
surfaces.
`AppShell` changes its
navigation to a controlled modal drawer below forty columns; callers own the
open state and command registry. `CommandPalette` filters caller-owned entries
and registry inspection snapshots against its controlled query, while `Tree`
receives expanded item snapshots. Application controllers own state and modal
lifecycle. `Chart` always exposes a
text value summary and uses that summary at narrow widths, so data remains
keyboard and accessibility friendly without colour, mouse, or Unicode glyphs.
`Inspector` renders bounded label/value pairs, keeps sensitive values redacted
unless explicitly shown, and switches to stacked properties below forty
columns so values remain visible on narrow terminals.

### Chart recipe

### Image and avatar surfaces

`Image` reserves the same `bounds` on every backend. `alt` remains its accessible
name; `cellFallback` supplies readable content on the cell backend, even when
rich content is retained. Loading and error labels take precedence over that content.
The old `Image` prop `fallback` is rejected; use `cellFallback` instead.

```tsx
import { Image, Avatar } from "@sytui/ui";

const preview = (
  <Image alt="Build graph" bounds={{ columns: 20, rows: 4 }} cellFallback="API -> worker" />
);
const identity = <Avatar alt="Alex Kim" initials="AK" shape="circle" size={4} />;
```

The same props are available from `@sytui/react`. A host still owns image
decoding, capability admission, generation matching, and lease cleanup; no
terminal protocol bytes are emitted by these components. Avatar `shape` selects
the native `rounded-full` or `rounded-none` style without changing its cell size;
caller classes and part styles retain precedence.

Pass one `series` entry per line, bar, or area series. Each entry has an `id`,
`kind`, and `points`; each point has a stable `id`, display `label`, and numeric
`value`. The chart below follows the live terminal width because `columns` is
omitted:

```ts
import { createElement } from "react";
import { createReactApp } from "sytui";
import { NativeElement } from "@sytui/react";
import { Chart, UI_THEME_PRESETS, withUIThemeGlyphs } from "@sytui/ui";

const theme = withUIThemeGlyphs(UI_THEME_PRESETS.dark);
const chart = Chart({
  label: "weekly builds",
  className: "w-full bg-surface border-border",
  width: 32,
  profile: "ascii",
  series: [
    {
      id: "builds",
      label: "Builds",
      kind: "bar",
      points: [
        { id: "mon", label: "Mon", value: 12 },
        { id: "tue", label: "Tue", value: 18 },
        { id: "wed", label: "Wed", value: 9 },
        { id: "thu", label: "Thu", value: 21 },
      ],
    },
  ],
});

const app = createReactApp({ element: createElement(NativeElement, { element: chart }), theme });
try {
  await app.run();
} finally {
  await app.close();
}
```

`columns` is terminal-cell width, not pixels; omit it for resize-aware sizing or
set it to an explicit region width such as `20`, `80`, or `120`. At fewer than
40 columns the visible rows collapse to label/value summaries; wider terminals
show the bars. `width` caps the bar width (32 cells here, 24 by default).
`renderChartCells` normalizes each dimension to at most 32,768 cells and rejects
an output area above 1,000,000 logical cells before materializing rows. Braille
also checks its derived 2-by-4 dot grid, bounded at 8,000,000 dot entries. These
are cell and dot-entry counts, not heap-byte limits.
`profile="ascii"` keeps the visual legible on monochrome terminals. The chart's
accessible `chart` value always retains the full label/value summary. Pass
`cellFallback` (an element or element array) to supply the cell replacement
without removing rich content from the retained tree. Rust selects the fallback
unless graphics owns the parent's rich content; `forceCell` and `profile="cell"`
retain their explicit cell-only policy. Fallback containers fill the parent's
content box without affecting intrinsic sizes, siblings, or scroll extents.
They and their descendants are display-only: no hits, focus, tab stops, or
duplicate accessibility announcements. Only one container per parent is allowed;
fallbacks cannot nest or contain overlays. The
`bg-surface` class resolves against the active theme; see the
[theme recipes](#theme-recipes).

`QRCode` encodes text or URLs as a deterministic QR Model 2 matrix. The
component keeps the standard four-module quiet zone by default, accepts
`errorCorrectionLevel: "L" | "M" | "Q" | "H"`, and uses `fallbackContent` when
the scaled symbol cannot fit the current terminal width:

```ts
import { QRCode } from "@sytui/ui";

const pairingCode = QRCode({
  columns: 80,
  content: "https://sytui.dev/pair",
  errorCorrectionLevel: "M",
  fallbackContent: "Resize for pairing code",
});
```

`quietZone` must be between four and sixteen modules and `scale` between one
and eight terminal cells per module. The public `encodeQRCode` helper returns
the stable cell matrix for hosts that need to own rendering.

`AsciiHeading` renders a bounded ASCII banner when there is room and falls back
to ordinary `Text` at twenty columns or in monochrome output. It ships only the
small `standard` and `compact` maps, keeping unsupported Unicode as readable text:

```ts
import { AsciiHeading } from "@sytui/ui";

const title = AsciiHeading({ columns: 80, text: "SyTUI", font: "standard" });
```

Command palette entries keep their command ID, so the same application action
can be reached from keyboard and pointer input without a second UI router:

```ts
import { CommandPalette, createActionRegistry } from "@sytui/ui";

const buildProject = (): void => undefined;
const actions = createActionRegistry();
actions.register("project.build", ({ inputRoute }) => {
  if (inputRoute === "keyboard" || inputRoute === "pointer") buildProject();
});
const palette = CommandPalette({
  open: true,
  items: [{ id: "project.build", label: "Build project", commandId: "project.build" }],
});
```

Render `palette` through the normal `@sytui/jsx` boundary and dispatch both
`Enter`/primary activation to `actions`; the binding carries the same command
ID for either route. Items without a command ID use `command-palette.execute`
and can be handled through the generated item action ID.

Pass a `TextInputController` as `queryController` to bind native typing to the
palette query, including palettes with an explicit `id`. The query keeps its
semantic identity and result relationships; ordinary explicitly identified
`Input` elements still require a manual binding. Subscribe to query and dialog
controllers with `createControllerSource` for native JSX or React's
`useSyncExternalStore` for React so edits and dismissal render fresh snapshots.
The displayed/searchable query normalizes newlines and is capped at 512
characters without truncating the controller's draft. Native editing continues
to use that draft; pointer caret correspondence for normalized/truncated drafts
is not guaranteed.

Use `CompactActions` when a toolbar has more commands than a narrow viewport
can show. It keeps a keyboard- and pointer-accessible trigger at compact
widths, moves the same bounded action list into a dismissible drawer, and
retains a legend for the supplied routes:

```ts
import { CompactActions } from "@sytui/ui";

const actions = CompactActions({
  columns: 20,
  rows: 8,
  items: [
    { id: "retry", label: "Retry", commandId: "job.retry", keys: ["r"] },
    { id: "cancel", label: "Cancel", commandId: "job.cancel", keys: ["Escape"] },
  ],
  open: false,
});
```

`open`, `expanded`, and the optional `ListController`/`DialogController`
remain caller-owned. Register the emitted toggle, action, scroll, and close
commands in the same action boundary used by the rest of the application;
Escape and outside secondary-click dismissal are included by default.

`Composer` is the compact, unified prompt surface. It keeps the editor and
one-row action rail together at narrow and wide widths, derives a one- or
two-row editor from the current draft unless `height` is supplied, and only
shows the stop action during loading. Put caller-owned chips, file previews,
or other bounded content in the named `attachments` slot:

```ts
import { Composer, Text } from "@sytui/ui";

const composer = Composer({
  controller,
  columns: 40,
  attachments: Text({ text: "report.pdf" }),
  loading: false,
});
```

Use `partStyles.root` for a shared visual surface and override the owned
`editor`, `actions`, `status`, `tools`, `tool`, or `attachments` parts when
needed. Use `partStyles.submit` and `partStyles.cancel` to style the actual
action buttons; these visual overrides do not change command IDs or loading,
disabled, focus, or pointer behavior. Action-part `style` accepts `paint` and
`glyphProfile`; `className` keeps caller-theme utility and alias resolution.
The Composer-owned layout and interaction policy is reapplied after utilities,
so classes cannot resize, disable, or defocus either control. Styles do not leak
into caller children.

Use `value` for a caller-controlled draft. Use `controller` when the caller
owns retained draft, caret, selection, focus, and undo state; if both are
provided, the controller snapshot supplies the editor value. Read a retained
draft with `controller.snapshot.value` and clear it with
`controller.setValue("")`. The default command IDs are `composer.submit` and
`composer.cancel`; set `submitCommandId` and `cancelCommandId` for custom
action IDs. Submission and cancellation expose the same command through
keyboard and primary-pointer routes. A pointer action leaves the attached
editor focused so the next draft can continue without an extra focus step;
loading keeps the editor and stop action available while disabling submission.
`Composer` only emits commands: the caller's action handlers set loading,
error, success, and idle/cancelled state, abort or invalidate active work on
cancel, and rerender the surface.

`Markdown` accepts a bounded source or append-only stream and projects headings,
paragraphs, links, fenced code, lists, quotes, and tables onto the same native
surfaces. Links are admitted only after URI and display validation; unsupported
markup stays text and terminal control sequences never become link authority.
OSC 8 remains host-owned and is emitted only when the negotiated route proves
that capability; unsupported routes keep the same text and command semantics.

Long documents can use `renderMarkdownRowWindow`. It returns a bounded
`element` with `totalRows`, `start`, `end`, and `continuation` evidence. Pass
that result to the public production CellFrame projector without splitting
fences, lists, or inline spans:

```ts
import { renderMarkdownRowWindow } from "@sytui/ui";
import { projectSytuiCellFrameWindow } from "sytui";

const window = renderMarkdownRowWindow({ source }, { columns: 80, rows: 24 });
const frame = await projectSytuiCellFrameWindow(window, {
  viewport: { columns: 80, rows: 24 },
});
void frame;
```

Markdown accepts typed `theme` slots for headings, links, inline and fenced
code, quotes, rules, list markers, and inline emphasis. Slots accept a utility
class or `{ className, style }`; `partStyles` wins over theme values. Set
`theme.codeBlockIndent` for a bounded visual prefix and use the line-scoped
`theme.highlightCode` contract for safe syntax tokens.

Catalogue `Text` is terminal-native and selectable by default; set
`selectable: false` for labels, markers, and other chrome. `RichText`,
`CodeBlock`, `LogViewer`, `Diff`, and transcript bodies keep their source text
on that native path, so terminal search and selection do not depend on a second
rendered copy. A PaintIR or media surface is not treated as terminal text:
provide its bounded semantic value/fallback and use the framework copy/search
route when a host promotes text to raster output. SyTUI exposes framework
semantics only and makes no desktop accessibility or screen-reader claim.

`CATALOGUE_MANIFEST` exposes the versioned, immutable catalogue. Its
`CATALOGUE_REVISION` and `CATALOGUE_HASH` identify the canonical component
metadata; each entry includes discoverable props, states, aliases, an
executable example, and a headless contract. The contract names stable parts,
data attributes, observable events, emitted semantic roles, and the optional
default theme recipe. `getCatalogueContract(name)` resolves that metadata by
component name or alias. Data attributes describe the styling surface only;
they are not extra JSX transport, and cross-language state remains owned by
the native semantic runtime. Use `verifyCatalogueHash()` before consuming a
persisted manifest.
`CATALOGUE_TRUSTED_HASHES` is the checked-in trust ledger used by
`verifyCatalogueHash()`; unsupported revisions and hashes fail closed.
`verifyCatalogueHash` accepts an unknown runtime or persisted manifest and
returns `false` for malformed data or unknown fields.

Renderer-wide text selection is grapheme-safe and remains separate from input
and table selection. Hosts can retain a `TextSelectionController` from
`@sytui/controllers`, feed it the latest native frame spans, and use its
`cell`, `word`, or `line` snapshots for keyboard and pointer parity. `copy()`
returns only visible selectable text; clipboard ownership remains with the
host. Embedded `TerminalSurface` selection stays caller-owned.

The representative controls and surfaces accept typed `partStyles` maps for
root, content, item, tab, panel, value, and backdrop overrides. The contract's
recipe precedence is default recipe, caller utilities, typed style, then the
most-specific part override; an override recipe replaces the first-party paint
without changing the component's bindings or semantic state.

`LogViewer` keeps a bounded tail and exposes a focusable scroll surface by
default. Its `ArrowUp`/`ArrowDown`, `k`/`j`, PageUp/PageDown, Home/End, and
wheel routes dispatch `log.previous`, `log.next`, `log.page-previous`,
`log.page-next`, `log.first`, `log.last`, and `log.scroll`; set `navigation:
false` when an application owns those routes. Loading, failure, and empty logs
retain visible lifecycle states and disable scrolling until records are
available.

`ProcessView` presents a caller-owned `ProcessSessionController` snapshot and
already-drained output. It renders lifecycle status, bounded output, and
cancel/restart commands, but it never starts, stops, drains, or supervises a
process. Keep the session controller, command handlers, and cancellation policy
in the application and rerender from its immutable snapshot:

```ts
import { ProcessView } from "@sytui/ui";

const process = ProcessView({
  controller,
  columns: 80,
  showControls: true,
});
```

`TerminalSurface` presents a caller-owned bounded child `CellFrame`/`CellSurface`
and optional scrollback. It does not parse a PTY, own a child process, emit
terminal protocol bytes, or take over parent-terminal lifecycle. Input, resize,
copy, cleanup, and native admission remain explicit callbacks or host-owned
controller boundaries; unsupported admission keeps the bounded fallback visible.

```ts
import { TerminalSurface } from "@sytui/ui";

const terminal = TerminalSurface({
  controller: childTerminalController,
  columns: 80,
  rows: 24,
});
```

`DataGrid` accepts a synchronous `source` for indexed data and a retained
`DataGridQueryResource` for database, worker, or server queries. Create the
resource with `createDataGridQueryResource`, call `request({ offset, limit,
activeId })`, subscribe and re-render from its immutable snapshot, then call
`dispose()`. Superseded requests are aborted and stale completions are
discarded; the previous bounded page remains visible while loading or after an
error. `retry()` and `cancel()` provide explicit recovery without a second
application cache or generation adapter.

`Image` is a host-neutral, capability-gated image
surface. Supply explicit terminal-cell `bounds`, an accessible `alt`, and a
validated base64 `source`; without an explicit host image capability it renders
the alt text inside the same bounded surface. Capabilities alone never activate
a native surface: pass an active lease from `createMediaCapabilityHandoff`,
along with its matching session `generation`. The handoff binds each lease to
the validated source, cell bounds, generation, and `sytui.media/0.1` protocol;
stale, reused, forged, or mismatched leases fall back to the alt text.
`createMediaCapabilityHandoff` lets a host-owned decoder acquire release-once
leases while keeping terminal protocol bytes outside the public UI package.
Pass an optional `AbortSignal` to `handoff.acquire` to cancel decoding and
release the host lease safely.
`Image` accepts no protocol or ANSI input, and payloads are bounded before a
decoder is called. Host release failures retain the lease until the host
acknowledges cleanup; callers may retry up to the bounded release-attempt
limit. If handoff disposal still has unresolved leases, it throws a
`MediaCleanupError` whose `receipt.unresolved` entries identify each lease,
attempt count, and terminal or retryable failure state. A later disposal call
retries unresolved leases, while terminal failures stop making host calls.

For bounded visualization descriptors created with `@sytui/core`, use the
re-exported `mountCustomSurface(surface, slot, options)` helper. It keeps the
surface in the normal semantic tree, forwards viewport/profile/clip input,
retains entry styles and semantic/hit owners, and supplies paired keyboard and
primary-pointer routes. A `fallback` child and the surface's accessible summary
remain available when no entries render or the surface is disposed.

`Grid` is the generic cell-layout primitive for dashboards and other visual
arrangements that are not tables. Give it explicit terminal-cell `columns` and
`rows`, an optional `gap` (or `rowGap`/`columnGap`), and either ordinary
`children` for row-major placement or `items` made with `GridItem` for
one-based placement and bounded spans. It lowers to ordinary row and column
views, so the Rust layout adapter remains the only geometry solver:

```ts
import { Grid, GridItem, Text } from "@sytui/ui";

const dashboard = Grid({
  label: "dashboard",
  columns: [
    { kind: "fraction", weight: 1 },
    { kind: "fraction", weight: 2 },
  ],
  rows: [3, 3],
  gap: 1,
  viewportColumns: 20,
  items: [
    GridItem({ row: 1, column: 1, children: Text({ text: "Jobs" }) }),
    GridItem({ row: 1, column: 2, children: Text({ text: "Activity" }) }),
  ],
});
```

`Grid` is intentionally not a `DataGrid`: it has no rows, columns, sorting,
selection, or data-source semantics. Tracks, placements, spans, and dimensions
are bounded before lowering, and the root remains a labelled `region`.

The public primitives return immutable authoring values and need no framework
or terminal handle:

```ts
import { Column, Text } from "@sytui/ui";

const view = Column({ children: [Text({ text: "hello" })] });
if (view.kind !== "view") throw new Error("unexpected UI root");
```

Pass the value to `@sytui/jsx` or `sytui` to project and render it. See
the [support and handoff matrix](../sytui/STABILITY.md) for component status,
route limitations, and SyTUI integration rules.

Use `CenteredStage` for content that should stay readable on wide terminals
without doing viewport math at each callsite. It defaults to an 80-cell stage,
centers it when space allows, and uses the full terminal width below that
bound:

```ts
import { CenteredStage, Text } from "@sytui/ui";

const content = CenteredStage({
  id: "main-content",
  label: "main content",
  maxWidth: 80,
  children: Text({ text: "Ready" }),
});
```

The stage preserves its semantic label and ID and accepts the normal
`className` override.

Wrapper libraries can preserve the same variable-level typo checks with the
exported `CatalogueComponent<Props>` contract:

```ts
import { Button, type ButtonProps, type CatalogueComponent } from "@sytui/ui";

const ActionButton: CatalogueComponent<ButtonProps> = Button;
const props = { label: "Open", commandId: "open" };
const button = ActionButton(props);
```

Unknown keys are rejected before they reach the runtime normalizer. Use
`createElement` from `@sytui/jsx` only when intentionally carrying a bounded,
namespaced extension record.

`Button` and `Input` set focusable semantics and ship equal keyboard/pointer
bindings by default. Pass `bindings` to replace those routes with application
commands; the public scene projector keeps the resulting IDs and semantics
portable across terminal hosts.

`Dialog`, `Popover`, `CommandPalette`, and `ConfirmDialog` use an opaque,
theme-backed surface by default so dense content beneath an overlay cannot show
through uncovered cells. Set `transparent: true` when an overlay intentionally
needs to reveal its underlay. Caller `className` utilities and typed paint still
override the default surface, while a custom `style.recipe` remains the complete
surface replacement path.

For conditional utility composition, use the exported `cx` helper. It accepts
falsy branches and nested arrays, while the canonical compiler still validates
the final utility list and expands theme aliases:

```ts
const panelClassName = cx("col gap-1 p-1 bg-surface", state.selected && "selected:bg-selection", [
  state.compact && "overflow-clip",
  "border-border",
]);
const panel = Panel({ className: panelClassName, children: "content" });
```

Semantic colour utilities also accept the familiar Tailwind-style `text-*`
spelling as an alias for `fg-*`:

```ts
const heading = Text({ text: "Build complete", className: "text-success bold" });
```

Selection components accept the headless `TabsController`, `ListController`,
or `TableController` through `controller`. `Input` and `Editor` accept a
`TextInputController`; `Dialog` and `Popover` accept a `DialogController`.
Controllers are read only while authoring a scene and never become serialized
props. Subscribe to a controller, render again from its immutable snapshot,
and use `dispatchControllerAction` at the action boundary when a registry
binding needs to drive the same controller. A controller with a mismatched
item identity is ignored rather than applying stale selection state.

Closed overlays render an empty, non-interactive view. Empty lists, tables, and
tabs render explicit muted labels, while disabled items keep their bindings
present but non-dispatchable. Component defaults remain terminal-safe: clipped
content and bounded tracks let the core renderer handle narrow viewports.

## Product recipes

The package test compiles the strict public recipes in
`test/fixtures/product-recipes.ts` and checks catalogue, component,
accessibility, extension, takeover-adapter, media-handoff, native-harness,
diagnostic, and redaction usage through package root exports. It also keeps the
20-column chart snapshot and package documentation links deterministic.

## Theme recipes

`withUIThemeGlyphs(theme)` installs the public catalogue recipes and glyph
fallbacks without replacing application-owned recipes. Use `style.recipe` for
the same visual contract from a custom component, or use the corresponding
Tailwind-like `className` composition:

```ts
import { withUIThemeGlyphs } from "@sytui/ui";
import { View } from "@sytui/jsx";

const themed = withUIThemeGlyphs(theme);
const panel = View({ style: { recipe: "ui-panel" }, children: "content" });
```

The bounded names cover surfaces, panels, dialogs, menus, tables, status,
loading/error/disabled states, and button/input/radio/checkbox/switch controls.
Focus, selection, and disabled variants retain an emphasis cue when the host
has no colour; ASCII glyph fallbacks come from the same theme helper.

`UI_THEME_RECIPE_CONTRACTS` is the typed inspection surface for this catalogue:
each entry joins its recipe, utility class, state axes, typography role, and
glyph policy. `inspectUIThemeRecipe(theme, name, options)` compiles one entry
for a terminal environment and reports the resulting paint contrast. To opt
out of catalogue paint while retaining caller-owned utilities, use
`uiThemeClassName(name, { paint: false, source: "..." })`; a custom
`style.recipe` remains the complete replacement path for a component.

`UI_THEME_PRESETS` supplies four complete palettes (`dark`, `light`,
`high-contrast`, and `distinctive`) for the same semantic recipes. Each preset
includes terminal-cell colours, token aliases, utility aliases, and the
Unicode/ASCII glyph fallbacks used by the catalogue. Use a preset as-is or
spread its tokens and recipes into an application-owned theme; caller recipes
remain the most specific paint replacement.

After building the package, run `node --test test/public-import.test.mjs` to
verify the compiled public entrypoint. The package test command runs this
smoke check after the source suite.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
