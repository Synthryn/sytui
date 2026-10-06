# SyTUI product guide

This guide covers the shipped component catalogue and the product seams that
are useful in an application. Import application code from `sytui` and
`sytui/ui`; import `@sytui/testing` only from development and test code. The
[API guide](./api.md) documents the complete facade and the
[stability matrix](../STABILITY.md) defines the current incubation boundary.
Set the project's JSX options once as shown in the [facade README](../README.md);
these examples do not need per-file runtime comments.

## Catalogue

`sytui/ui` is the standard component catalogue. `CATALOGUE` is an immutable,
versioned list of the executable definitions. Each definition includes its
category, props, states, aliases, and a renderable example. Check a persisted
catalogue with `verifyCatalogueHash()` before using it.

The catalogue is grouped below. The names are public exports, not import paths
for implementation modules.

| Group                 | Components                                                                                                                                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout                | `AppShell`, `ResponsiveShell`, `Stack`, `Sidebar`, `Navbar`, `Panel`, `Focusable`, `Box`, `Column`, `Row`, `Overlay`, `ScrollArea`, `SplitPane`                                                                                                    |
| Content               | `Text`, `RichText`, `Markdown`, `CodeBlock`, `Diff`, `Transcript`, `LogViewer`, `ProcessView`, `TerminalSurface`, `Inspector`, `Chart`, `KeyboardLegend`, `Media`, `Image`, `ThemePreview`                                                         |
| Forms                 | `Button`, `Input`, `Editor`, `Composer`, `Form`, `FormField`, `Checkbox`, `Radio`, `RadioGroup`, `Switch`, `SecretInput`, `Select`, `Combobox`, `SegmentedControl`                                                                                 |
| Navigation            | `List`, `Table`, `Tabs`, `Tree`, `Menu`, `ContextMenu`, `CommandPalette`                                                                                                                                                                           |
| Overlays and feedback | `Dialog`, `Drawer`, `Popover`, `Alert`, `ConfirmDialog`, `Toast`, `ToastStack`, `Progress`, `StatusBar`, `StatusState`, `EmptyState`, `LoadingState`, `FailureState`, `Badge`, `Divider`, `Spinner`, `Meter`, `Pagination`, `Accordion`, `Tooltip` |
| Agent workflow        | `AgentStream`, `StructuredToolParts`, `ApprovalQueue`, `QuestionQueue`, `PromptCompletion`, `PromptHistory`, `PromptTools`, `WhichKey`                                                                                                             |
| Data and documents    | `DataGrid`, `VirtualizedList`, `DocumentEditor`                                                                                                                                                                                                    |
| Theme                 | `ThemePicker`                                                                                                                                                                                                                                      |

All catalogue components return immutable authoring values. They accept the
shared style, semantic, binding, and child props where those props make sense.
Use `label`, `emptyLabel`, `description`, and `tone` to give a surface a useful
name and state. Closed overlays are empty and non-interactive. Empty, loading,
failure, and disabled states remain visible and do not pretend that an action
succeeded.

## A responsive recipe

Keep state, I/O, and command handlers in the application. Give a shell a
measured width, use semantic labels, and provide a visible loading or failure
branch for asynchronous work:

```tsx
import { createApp, createAppSource, type UIActionContext } from "sytui";
import { AppShell, Button, LoadingState, Panel, Stack, StatusBar, Text } from "sytui/ui";

interface State {
  readonly status: "loading" | "ready" | "failed";
}

const source = createAppSource<State>({
  initialState: { status: "loading" },
  render: (state, context) => {
    const columns = context?.viewport.columns ?? 80;
    return (
      <AppShell
        columns={columns}
        label="build dashboard"
        statusBar={<StatusBar items={[{ id: "status", label: "Status", value: state.status }]} />}
      >
        <Stack direction="column">
          <Panel label="builds">
            {state.status === "loading" ? (
              <LoadingState label="Builds" />
            ) : (
              <Text text={state.status} />
            )}
            <Button commandId="build.retry" label="Retry">
              Retry
            </Button>
          </Panel>
        </Stack>
      </AppShell>
    );
  },
});

const actions = {
  "build.retry": (_context: UIActionContext): void => source.setState({ status: "loading" }),
};

const app = createApp({ source, actions });
try {
  await app.run();
} finally {
  await app.close();
}
```

At narrow widths, `ResponsiveShell` stacks content or opens a controlled
drawer, `DataGrid` switches to labeled records, and content surfaces preserve
labels rather than relying on color or horizontal clipping. Test the same
recipe at 120, 80, 40, and 20 columns. `createApp` is caller-managed;
`runApp` owns the high-level run and its default process interrupt policy.

## Component motion and responsive customization

Motion is a component contract, not browser CSS. The host owns the cadence and
re-renders an indeterminate `Progress` with an integer `frame`; it can disable
the marker and live announcements for reduced-motion or no-motion preferences:

```ts
import type { UIElement } from "sytui";
import { Drawer, Progress, Text } from "sytui/ui";

export function progress(frame: number, reducedMotion: boolean): UIElement {
  return Progress({
    columns: 20,
    frame,
    indeterminate: true,
    animated: !reducedMotion,
    reducedMotion,
    noMotion: reducedMotion,
    label: "syncing",
  });
}

export function navigation(columns: number, open: boolean, remoteSession: boolean): UIElement {
  return Drawer({
    columns,
    open,
    label: "navigation",
    motion: remoteSession ? "none" : "decorative",
    remoteSession,
    children: Text({ text: "navigation links" }),
  });
}
```

`Drawer` keeps Dialog focus and dismissal semantics. `motion: "decorative"`
does not promise a terminal timeline; `motion: "none"`, `reducedMotion`, and
`remoteSession` select a static presentation. Tailwind/CSS transitions,
durations, animations, and keyframes remain unsupported by the current typed
terminal motion route. Use the [animation and motion cookbook](../../../docs/site/guides/animation-and-motion.md)
for the full boundary and deterministic test recipe.

For custom responsive styles, call `responsiveConditions(viewport)` and merge
them with `withResponsiveStyle(style, viewport)`. The helpers provide
cell-based `narrow`, `wide`, and `compact` evidence; they do not emulate
browser pixels. The [responsive layout recipe](../../../docs/site/guides/responsive-layout.md)
shows the strict TypeScript form and resize boundaries.

## Controlled forms

Keep text editing in a headless `TextInputController` and attach it to the
public `Input` component with `createInputRef`. The ref gives `runApp` the
controller it needs without a scene ID or a manual subscription. Keep the
controller alive until the app closes:

```tsx
import { createInputRef, runApp, staticSource, type UIElement } from "sytui";
import { Form, FormField, Input, TextInputController } from "sytui/ui";

interface SearchForm {
  readonly controller: TextInputController;
  readonly view: UIElement;
}

function createSearchForm(): SearchForm {
  const controller = new TextInputController({ maxLength: 80 });
  const inputRef = createInputRef(controller);
  return {
    controller,
    view: (
      <Form label="search" submitCommandId="search.submit" submitLabel="search">
        <FormField label="query">
          {inputRef.attach(<Input controller={controller} label="query" />)}
        </FormField>
      </Form>
    ),
  };
}

const form = createSearchForm();
try {
  await runApp({
    source: staticSource(form.view),
    actions: { "search.submit": (): void => undefined },
  });
} finally {
  form.controller.dispose();
}
```

`Form` supplies a semantic submit button; replace the example action with the
application's validation and submit path. `FormField` keeps the input's label
and validation surface together, while the controller remains caller-owned.

## Process and terminal surfaces

`ProcessView` is an observational presentation for a caller-owned
`ProcessSessionController`. Pass its immutable snapshot or already-drained
output to render status, bounded logs, and cancel/restart commands. The view
does not start, stop, drain, or supervise a process; the application owns the
session lifecycle and rerenders after controller updates.

```ts
import { ProcessView } from "sytui/ui";

const processView = ProcessView({
  controller: processSession,
  columns: 80,
  showControls: true,
});
```

`TerminalSurface` is a bounded child-cell presentation. It accepts a
caller-owned `CellFrame`/`CellSurface` or controller snapshot and keeps input,
resize, copy, cleanup, and native admission at explicit host-owned boundaries.
It never owns a PTY or child process, parses terminal ownership, emits parent
terminal protocol bytes, or replaces the host lifecycle. Unsupported or
unavailable admission remains a labeled fallback.

```ts
import { TerminalSurface } from "sytui/ui";

const terminalView = TerminalSurface({
  controller: childTerminalController,
  columns: 80,
  rows: 24,
});
```

Keep process supervision and PTY ownership in the application or host adapter;
these components only project caller-owned state through the public UI
boundary.

## DataGrid and large data

Use eager `rows` for a small, already materialized table. Use
`createDataGridSource` for an indexed or query-backed collection. A grid has
one row authority: `rows`, `source`, `dataSource`, a `queryResource`, or no
rows while loading.
Do not pass more than one. Filtering, sorting, and identity lookup belong in a
source-owned query so the renderer does not enumerate the collection:

```ts
import {
  createDataGridSource,
  DataGrid,
  type DataGridQueryRequest,
  type DataGridQueryResult,
} from "sytui/ui";

const source = createDataGridSource({
  count: 100_000,
  query(request: DataGridQueryRequest): DataGridQueryResult {
    // Replace this bounded stub with an application-owned indexed query.
    void request.filterQuery;
    return { totalCount: 100_000, start: request.offset, rows: [] };
  },
});

const grid = DataGrid({
  label: "jobs",
  columns: [
    { id: "name", label: "Name", sortable: true },
    { id: "state", label: "State" },
  ],
  source,
  viewportColumns: 80,
  maxMaterializedRows: 32,
  filterQuery: "running",
  sortColumnId: "name",
  sortDirection: "ascending",
});

source.dispose();
void grid;
```

For a database, worker, or server query, keep the request lifecycle in a
retained `DataGridQueryResource`. It publishes immutable `idle`, `loading`,
`ready`, and `error` snapshots, aborts superseded work, and discards stale
completions even when a reader ignores its signal:

```ts
import { createDataGridQueryResource, DataGrid, type DataGridQueryResult } from "sytui/ui";

const resource = createDataGridQueryResource({
  reader: async (request): Promise<DataGridQueryResult> => {
    return jobs.query({
      filter: request.filterQuery,
      offset: request.offset,
      limit: request.limit,
      signal: request.signal,
    });
  },
});
const unsubscribe = resource.subscribe(() => render());
void resource.request({ filterQuery: "running", offset: 0, limit: 32 });
const grid = DataGrid({
  label: "jobs",
  columns: [{ id: "name", label: "Name" }],
  queryResource: resource,
  viewportColumns: 80,
});
unsubscribe();
resource.dispose();
void grid;
```

The resource retains its last bounded page, selection, and focus while a new
request is loading or has failed. `retry()` repeats the last request and
`cancel()` returns to the retained page. The public diagnostics expose request
generation and stale-discard counts for deterministic tests.

The query limit is capped at 512 rows and the source count is capped at
1,000,000 rows. The default materialized body is 16 rows and the hard grid
materialization bound is 512 rows. Query results must be contiguous and must
report their logical start and total count. `dispose()` aborts the active query
and makes later queries empty. A column renderer runs only for materialized
rows. At a narrow width, rows are rendered as labeled records; selection,
sorting, keyboard navigation, pointer activation, and the `grid` accessibility
relationship remain explicit.

`VirtualizedList` is the alternative when a keyed fixed-height list is a better
fit. It materializes a bounded viewport plus overscan. Neither component is a
replacement for an application database, cache, or persistence layer.

## Editor and document editing

`Editor` is a bounded single-surface text editor backed by a
`TextInputController`. Use `DocumentEditor` with a `DocumentEditorController`
when the document is larger than one input surface:

```ts
import { DocumentEditor } from "sytui/ui";
import { DocumentEditorController, DocumentSource } from "@sytui/controllers";

const document = DocumentSource.fromString("first line\nsecond line");
const controller = new DocumentEditorController(document);
const view = DocumentEditor({
  controller,
  label: "notes",
  viewport: { topLine: 0, leftColumn: 0, width: 80, height: 12 },
  undoCommandId: "notes.undo",
  redoCommandId: "notes.redo",
  saveCommandId: "notes.save",
  cancelCommandId: "notes.cancel",
});
void view;
```

The controller owns pieces, revisions, edits, selection, and undo history. The
view reads only the admitted line window, exposes a textbox semantic, and
turns undo, redo, scroll, save, and cancel into application command IDs. A
stale generation or revision is rejected instead of overwriting a newer
document. Edit ranges use document coordinates and must be valid UTF-16
boundaries. Window length, line count, edit count, and inserted bytes are
bounded; a document that exceeds those limits must use a caller-owned source
or be split before admission. Dispose the controller when the owning workflow
ends.

For clipboard support, use the injected `ClipboardCapability` from
`@sytui/controllers`. Reads require a user gesture by default, all operations
carry cancellation and a deadline, and NUL/C0/C1/DEL controls are removed.
SyTUI never spawns a shell or editor. `createSytuiExternalEditorAdapter` is a
caller-owned handoff that returns a bounded receipt.

## Markdown and rich content

`Markdown` is a terminal projection, not an HTML renderer. It admits headings,
paragraphs, quotes, lists, tables, links, thematic rules, and fenced code.
Unsupported markup remains text. Links are checked for a valid URI and bounded
display text; terminal control sequences never become link authority. Use a
`MarkdownController` or append-only `chunks` for streaming content:

```ts
import { Markdown, MarkdownController } from "sytui/ui";

const controller = new MarkdownController();
controller.append("# Results\n\n");
controller.append("The result is arriving in chunks.");
const view = Markdown({ controller, label: "results", streaming: true });
void view;
```

The source bound is 262,144 characters, the block bound is 4,096, and inline
work per block is bounded. Tables and lists have bounded rows/items. Excess
content is represented by `markdown: content truncated`; it is not silently
claimed to be complete. `CodeBlock` has its own bounded source, line, token,
and token-length limits. A custom highlighter is called only for an admitted
fenced block and must return bounded token data.

For long retained documents, `renderMarkdownRowWindow` returns a bounded
element together with `totalRows`, `start`, `end`, and `continuation` evidence.
Pass the result to `projectSytuiCellFrameWindow` when a production CellFrame is
needed; parser block context remains intact across windows.

`RichText`, `Transcript`, `LogViewer`, `Diff`, and `Chart` use the same
renderer-neutral content boundary. Ordinary body text stays on the native
terminal path and is selectable/searchable without a hidden duplicate. Rich
content models expose bounded copy/search text alongside source ranges; set
`selectable: false` only for deliberate chrome such as line numbers or list
markers. Transcripts and logs retain bounded tails; diffs bound source lines
and intra-line work; charts retain a text value summary so a 20-column or
no-color view remains useful.

PaintIR text can be promoted to raster output when compositing requires it.
Raster text is not terminal-selectable, so its first-party chart path retains a
bounded semantic text value and an explicit limitation disclosure for framework
copy/search. This metadata is not an OS accessibility bridge, and unsupported
desktop or screen-reader behavior must not be inferred from it.

## Media and capability fallback

`Media` (also exported as `Image`) is a host-neutral surface. It does not
decode bytes or emit a terminal protocol itself. Provide an accessible `alt`,
explicit cell `bounds`, a validated base64 source, and a host-owned lease:

```ts
import { Media, createMediaCapabilityHandoff, createMediaSource } from "sytui/ui";

const source = createMediaSource({ mimeType: "image/png", data: "iVBORw0KGgo=" });
const sessionGeneration = "1";
const decoder = {
  acquire: () => ({ id: "preview-1", release: (): void => undefined }),
};
const handoff = createMediaCapabilityHandoff({
  capabilities: { images: true },
  acquire: (request) => decoder.acquire(request),
});
const lease = handoff.acquire(source, { columns: 20, rows: 8 }, sessionGeneration);
const view = Media({
  source,
  alt: "build preview",
  bounds: { columns: 20, rows: 8 },
  capabilities: handoff.capabilities,
  generation: sessionGeneration,
  ...(lease === null ? {} : { lease }),
});
void view;
```

Images are denied unless the host capability and a matching active lease are
present. Missing capability, stale generation, forged or mismatched leases,
unsupported metadata, cancellation, and oversized payloads fall back to the
sanitized alt text. The payload, dimensions, decoded pixels, surface cells,
and release attempts are bounded. Release is idempotent; unresolved cleanup is
reported by `MediaCleanupError` and can be retried through a later disposal.
Dispose the handoff after the owning session has released its leases.

## Diagnostics and visual inspection

Diagnostics are development-only, read-only projections. They explain one
coherent `testRender` output but cannot dispatch actions, mutate a controller,
read a terminal, or become a runtime authority. Use `@sytui/testing`:

```ts
import {
  createDiagnosticsInspector,
  createRenderDiagnostic,
  renderComponent,
  serializeRenderDiagnostic,
} from "@sytui/testing";
import { Text } from "sytui/ui";

const renderer = renderComponent(() => Text({ text: "ready" }), {
  viewport: { columns: 80, rows: 24 },
});
const diagnostic = createRenderDiagnostic(renderer.output);
const serialized = serializeRenderDiagnostic(renderer.output);
const inspectorResult = createDiagnosticsInspector(renderer.output, { maxEntries: 128 });
if (inspectorResult.ok) {
  const text = inspectorResult.value.captureText();
  const ansi = inspectorResult.value.captureAnsi();
  const png = inspectorResult.value.capturePng();
  void [text, ansi, png];
}
void [diagnostic, serialized];
renderer.dispose();
```

The render diagnostic reports bounded viewport, revision, hash, semantic,
accessibility, layout, style, focus, interaction, and optional timing
summaries. The visual inspector reports read-only scene, placement, paint,
focus, hit, queue, warning, and revision records. Text and ANSI captures are
bounded; PNG captures use a bounded raster. All diagnostic artifacts are
marked redacted and sensitive semantic owners remain redacted even when a
legacy caller supplies `redactSensitive: false`. Use `redactText` and
`redactJsonValue` for application-owned failure or replay data. Do not treat a
diagnostic hash as proof that a particular terminal emulator rendered pixels.

The native test harness is a separate deterministic boundary. It uses an
injected virtual clock and terminal input, emits canonical JSON and SHA-256
captures, and must be disposed after each test. It is not a replacement for a
physical PTY test.

## Accessibility

Accessibility semantics use the Rust-owned `accessibility:0.5` contract and
its generated TypeScript, Python, and Go projections. Frontends author the
component tree and state; the shared projection carries the role, accessible
name, description, value, checked/disabled/expanded/selected state,
relationships, and live-region policy. Every interactive surface needs a
stable accessible name and a route that can be reached by keyboard and pointer
input when pointer input is supported. A disabled control keeps its semantic
identity but does not dispatch. Empty and failure surfaces retain a useful name
and message. The [closed accessibility schema](../../../spec/sytui/schemas/accessibility.schema.json)
defines the wire fields and limits.

For a headless semantic view, project source nodes and open a bounded text
view:

```ts
import {
  createAccessibilitySnapshot,
  openAccessibilityView,
  type AccessibilitySourceNode,
} from "@sytui/core";

const node: AccessibilitySourceNode = {
  id: 1n,
  parentId: null,
  role: "status",
  name: "build status",
  state: { checked: null, disabled: false, expanded: null, selected: false },
  text: "ready",
};
const snapshot = createAccessibilitySnapshot({
  sessionGeneration: 1n,
  revision: 1n,
  focusedNodeId: 1n,
  nodes: [node],
});
const view = snapshot.ok ? openAccessibilityView(snapshot.value, { maxLines: 32 }) : snapshot;
void view;
```

`createAccessibilitySnapshot` validates IDs, parent relationships, state,
actions, ranges, bounds, and limits. Sensitive nodes retain role and name but
do not expose their value or text. A new session generation, recovery, or
explicit full resync emits a complete projection; an incremental render emits
only changed live announcements. `openAccessibilityView` marks the focused
record with `> ` and caps the returned lines. Cell output and native text keep
their semantic owners and text channels; raster promotion keeps the same
metadata and semantic/copy/search text instead of creating an inaccessible
pixel-only duplicate. The 20-column and no-Unicode forms therefore remain
semantic projections, not alternate accessibility models.

This is framework semantic metadata and a bounded textual view. It is **not**
OS screen-reader parity: SyTUI does not itself publish UIAutomation, AT-SPI,
AccessKit, or another platform accessibility tree. The optional
`AccessibilityNativeHost` is an injected cooperating-host seam and its
presence is not evidence that a terminal, PTY, SSH route, or emulator exposes
screen-reader APIs. Without such a separately implemented bridge, consumers
must use the semantic snapshot or textual projection and must not claim
UIAutomation/AT-SPI support.

Compound surfaces keep their relationships explicit: tabs reference their
tablist and active panel, grids reference their header and visible rows,
dialogs use a dialog role and label, and a narrow shell exposes its drawer
toggle as a button. Test role, name, value, focus, keyboard activation, pointer
activation, and the 20-column fallback together.

## Extensions

There are two distinct extension seams:

1. The declarative SDK accepts bounded value-only themes, token sets, keymaps,
   recipes, icon sets, and scene templates. `computeDeclarativePackageDigest`
   covers the resource bytes; `loadDeclarativePackage` validates the manifest,
   core contract, extension API range, provenance, capabilities, platform, and
   resource profile before returning a package. Declarative values do not
   execute code or gain terminal authority.
2. The component host supervises a verified artifact through
   `loadComponentRunnerHandle` and an application-owned execution policy. The
   loader returns a typed redacted result for malformed input. Supply
   `artifactBytes` as canonical standard base64 for the complete module bytes,
   bind the same record through the policy's typed `trustedArtifact` field, and
   use the lowercase SHA-256 digest of the decoded bytes as `artifactDigest`.
   The artifact runs in a host-owned worker with bounded JSON frames, lifecycle
   quotas, capability intersection, restart limits, and an extension API range.
   A raw caller closure is not an accepted runner. Production admission
   requires a fail-closed OS/process boundary and Node permission checks on a
   supported POSIX runtime; unsupported platforms and runtimes are refused
   before artifact evaluation. Artifact code has no Node built-in imports or
   filesystem, network, child-process, process, or environment authority. That
   restriction applies to artifact code only: the SyTUI host itself opens
   private runtime paths and spawns the isolated worker that executes it; those
   host operations are not authority granted to artifact code. This is a
   defence-in-depth trust boundary, not a formally verified sandbox; manifest
   imports and scopes do not remove these restrictions.

Use `createSytuiExtensionAdapter` only after the caller has an admitted
manifest and host-produced handle. Missing or incompatible ranges, unavailable
required capabilities, stale generations, invalid provenance, malformed
payloads, and resource-limit violations fail closed with a typed remedy.
Production policies must not rely on the migration-only legacy API window.
Keep extension state app-local; there is no process-global component registry.

## Recipes and test expectations

For each product workflow, keep a public-path recipe that checks:

- loading, empty, failure, disabled, selected, and narrow states;
- one semantic command exercised by both keyboard and pointer routes;
- role, name, value, relationships, and focus assertions;
- Unicode, ASCII, no-color, and resize behavior;
- disposal, cancellation, stale revision, and rejected-action behavior;
- a packed consumer import when the workflow crosses a package boundary.

Use `@sytui/testing` for deterministic component and native-harness tests,
then add a PTY test when physical terminal ownership, input, resize, or
restoration is part of the workflow. The repository's product recipe fixture
compiles public imports and renders every catalogue definition. Its narrow
capture, accessibility projection, extension admission, media fallback,
diagnostic redaction, and native capture checks are the executable companion
to this guide.
