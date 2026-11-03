# SyTUI public API

This guide describes the application-facing package surface. Runtime
application code enters through the public `sytui` and `sytui/ui` entrypoints;
the separate `@sytui/controllers` and `@sytui/testing` package roots are
available for headless controller and development-test use. Implementation
subpaths are not a consumer integration contract.

SyTUI is private incubation software. Package versions are `0.0.0`, the
packages are not published to a registry, and the support matrix is not a
stable-release promise. The supported development path is Node `>=22.22.1 <23`
and TypeScript at the public boundary, with the host-native Rust renderer behind
the facade. There is no JavaScript renderer fallback.

## Entry points

| Import                  | Use                                                                     |
| ----------------------- | ----------------------------------------------------------------------- |
| `sytui`                 | Application lifecycle, source helpers, render options, and public types |
| `sytui/ui`              | The standard component catalogue                                        |
| `sytui/starter`         | The private deterministic starter generator                             |
| `sytui/jsx-runtime`     | JSX compiler target selected automatically by TypeScript                |
| `sytui/jsx-dev-runtime` | Development JSX compiler target selected automatically                  |
| `@sytui/controllers`    | Headless controllers for adapter and advanced integration code          |
| `@sytui/testing`        | Deterministic component and interaction tests (development only)        |

For native JSX, set `jsx` to `"react-jsx"` and `jsxImportSource` to `"sytui"` in
the consumer project's `tsconfig.json`; TypeScript selects the facade runtime
without per-file JSX comments. React authoring instead uses
`jsxImportSource: "@sytui/react"`; follow the
[React SDK guide](../../sytui-react/README.md) for its public components and roots.
Both supported paths use the native `sytui` host. The examples below use native JSX.

Application code should import lifecycle, source, action-handler, and theme
contracts from `sytui`, and components, action bindings, and catalogue
controllers from `sytui/ui`. Import the testing harness from the
`@sytui/testing` package root in development or test files. Do not import
`@sytui/host-node`, `@sytui/jsx`, `@sytui/ui`, or another implementation
package directly for runtime application code. The local packed install in the
[quickstart](./quickstart.md) supplies those dependencies without making
implementation modules part of the application API.

There are no `sytui/controllers`, `sytui/actions`, `sytui/themes`, or
`sytui/testing` subpaths. Use the owning public root shown in the table above.

## Application lifecycle

New applications use `createReactApp({ element, ...options })` from `sytui`.
Import components from `@sytui/react` and select that package as the JSX import
source. The returned `SytuiApp<null>` owns one persistent React root; closing
or disposing the app unmounts it and releases effects and action registrations.
Construction failure also unmounts the root. React hooks own application state.

`ReactAppOptions` accepts all `SytuiAppOptions<null>` options except `source`:
`element: ReactNode` replaces it. Theme, keymap, actions, input bindings,
interaction options and advanced host options retain the existing semantics.
Like `createApp`, this entrypoint leaves process signal ownership to the caller.
Use `try { await app.run(); } finally { await app.close(); }`.

The following source-backed entrypoints remain for downstream migration:

- `runApp({ source, ...options })` creates and runs an app, then resolves with
  the run receipt. It installs the default interrupt handling for the run.
- `createApp({ source, ...options })` creates an app for a caller-owned
  lifecycle. Call `run`, `start`, `step`, and `close` or `dispose` explicitly;
  it does not install process signal handlers for the caller.

`createSytuiApp` and `runSytuiApp` are explicit-name aliases for the same
operations. Prefer `createApp` and `runApp` in new application code.

```tsx
import { createApp, staticSource } from "sytui";
import { cx } from "sytui";
import { Panel, Text } from "sytui/ui";

const app = createApp({
  source: staticSource(
    <Panel label="status">
      <Text text="ready" tone="success" />
    </Panel>,
  ),
});

try {
  await app.run();
} finally {
  await app.dispose();
}
```

The returned `SytuiApp` exposes these lifecycle and observation methods:

- `start()` initializes the host and returns a snapshot.
- `step()` advances one deterministic host step.
- `run()` runs until the source or host closes.
- `close()` and `dispose()` close idempotently and restore owned terminal state.
- `invalidate()` requests a repaint when the source changed externally.
- `whenIdle()` waits for queued host work to settle.
- `interaction` exposes typed keyboard, text, paste, pointer, focus, and
  resize dispatch for an embedding or test harness.
- `styleEnvironment` reports the resolved terminal style capabilities.

A caller should use one lifecycle owner. Do not run a SyTUI app inside another
component that also owns raw mode, process signals, terminal restoration, or
stdin parsing.

## Application keymaps

Define application commands once and pass the authored keymap to `createApp` or
`runApp`. SyTUI compiles these routes through the same command registry used by
scene bindings, so keyboard dispatch, the visible legend, and command-palette
rows cannot drift. Use `compileKeymap` (or `defineKeymap`) to validate and
inspect a map before constructing the lifecycle; `app.keymap` exposes the
immutable inspection, legend, and palette metadata for shared projections.

Multi-stroke routes accept spaces or `>` between strokes and use the bounded
`keymapOptions.timeoutMs` setting. The transport parser uses the same deadline
by default; set `transportTimeoutMs` only when a host deliberately needs a
different bounded escape-record deadline. The compiled `timeoutProfile` keeps
both values visible for diagnostics. Equal-precedence conflicts fail
compilation; prefix conflicts are reported in `inspection.diagnostics` or
rejected with `prefixConflicts: "reject"`.

While a prefix is pending, `app.interaction.snapshot.keySequence` exposes the
bounded progress, available route contracts, and overlap diagnostics. Render
`pendingDisplay` as a concise help hint and offer Escape as the safe
cancellation path; the pending sequence is also discarded at its deadline:

```ts
import { compileKeymap, createApp, staticSource } from "sytui";

const source = staticSource({
  kind: "text",
  key: null,
  props: { text: "ready" },
  children: [],
});
const keymap = compileKeymap(
  [{ id: "palette.open", title: "open palette", source: "application", keys: "g g" }],
  { timeoutMs: 1_000 },
);
if (!keymap.ok) throw new Error(keymap.error.code);

const app = createApp({ source, keymap: keymap.value });
const progress = app.interaction.snapshot.keySequence;
if (progress?.pendingDisplay !== null && progress?.pendingDisplay !== undefined) {
  // Show `progress.pendingDisplay`; dispatch Escape to cancel safely.
}
```

### Interaction observers

`interactionOptions` adds callback-only observers without exposing the command
registry, focus manager, hit tester, or terminal host. `onCommand` and
`onCommandAsync` receive semantic command invocations; their return values are
ignored. A normal `void` callback is therefore sufficient, and an async
observer may return `Promise<void>`. Keyboard, text, paste, and resize
observers remain available when an embedding needs to observe or handle those
routes directly.

```ts
import { createApp, type SytuiCommandInvocation } from "sytui";

const onCommand = (invocation: SytuiCommandInvocation): void => {
  if (invocation.commandId === "task.add") {
    // update application state here
  }
};

const app = createApp({ source, interactionOptions: { onCommand } });
```

Use `actions` for the preferred semantic command-handler map when application
logic should receive the richer `UIActionContext`. Use observers only for
cross-cutting logging, integration notifications, or an embedding that owns
the command behavior itself.

### Moving focus

`app.interaction.focus(nodeId)` moves keyboard focus to one target from the latest
committed frame, for example the field a settings search result names or the
editor an application wants focused when a workspace opens. It returns
`{ ok: true, value: nodeId }`. A target that is not visible, enabled and
focusable is refused with `interaction-focus-invalid`, and focus stays where it
was. The call never queues: request focus after the frame that contains the
target has committed, such as after `await app.whenIdle()`.

### Pointer and touch input

`SytuiInputMouseEvent` is the compatibility spelling for all cell-based
pointer input. Host-native samples may carry `device`, `pointerId`,
`isPrimary`, `contactCount`, and `contactPolicy`; the public facade fills
legacy omissions as `mouse`, `0`, `true`, `1`, and `single-primary`. A native
touch cancellation is delivered as `action: "cancel"` and must clear any
application drag or selection state without treating it as a release.

SyTUI currently admits one primary contact at a time. A host must label a
simultaneous-contact sample with `contactPolicy: "multi-contact"`; the
single-contact interaction bridge rejects that sample rather than collapsing
two contacts into one drag. The typed `SytuiInputPointerEvent` describes the
fully normalized shape for consumers that need the identity fields.

Host streams and lifecycle controls are private-incubation options under the
`advanced` property. For example, `runApp({ source, advanced: { interrupts: {
signalPolicy: "caller" } } })` leaves process-signal ownership with the
embedding application. Use `createApp` when the caller owns the complete
terminal lifecycle; set `advanced.interrupts.enabled` to `false` only when the
caller also handles Ctrl-C input.

`advanced.screenMode` selects the owned terminal region. It defaults to
`"alternate-screen"`, while `"main-screen"` keeps the main buffer and
`"split-footer"` reserves a footer. Split-footer rendering uses
`advanced.footerHeight` (12 by default, capped to the terminal height) and
exposes the footer dimensions separately from `terminalWidth` and
`terminalHeight` on the render context. Its default
`advanced.externalOutputMode` captures configured output writes in FIFO order
above the footer; use `"passthrough"` to leave those writes unchanged. Captured
output is valid only for split-footer mode. Custom streams can set
`advanced.remote` to avoid inheriting local terminal environment hints and
must call the returned app's resize path when their dimensions change.

### Native session ownership

`advanced.nativeSession` changes only the terminal mode and native-frame output
owner. It does not replace the injected Node stream boundary; the host and
native session retain simultaneous, explicit responsibilities:

| Boundary                              | Node host responsibility                                                                                    | Native session responsibility                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Input reads and parser admission      | Reads the injected stream and forwards bytes through native ingress                                         | Parses admitted bytes and publishes input events                                                  |
| Frame writes                          | Suppresses host-authored frames; a host-forwarded native frame may drain through the injected output stream | Produces native frames; native-direct bytes bypass the host writer                                |
| Terminal modes                        | Owns host mode leases; native output mode leaves these leases disabled                                      | Owns native raw, screen, and related physical modes                                               |
| Resize                                | Observes the stream or explicit resize source and forwards dimensions                                       | Applies each forwarded resize                                                                     |
| Stream, resize, and process listeners | Installs and removes all Node stream/resize/process listeners and owns signal policy                        | Installs no Node stream or process listeners                                                      |
| Cleanup                               | Detaches listeners, restores host flow, and closes the host                                                 | Restores native modes; app disposes a factory-created session, caller disposes a borrowed session |

`advanced.inputOwnership`, `advanced.interrupts`, and injected stream cleanup
therefore remain host or caller controls. A native session does not imply a
native Node stream or signal backend. A borrowed native session remains the
caller's responsibility after `app.close()`; dispose it to restore its native
terminal modes. A factory-created session is app-owned and is disposed during
app cleanup.

The owned runner observes `SIGINT` and `SIGTERM`, plus `SIGHUP`, `SIGQUIT`,
`SIGABRT`, and `SIGPIPE` on POSIX hosts (`SIGBREAK` on Windows). An injected
`process` boundary may declare its `supportedSignals`; when omitted, SyTUI
probes the host's candidate signals and fails closed if registration is not
supported. `SIGTSTP` and `SIGCONT` use the separate typed
`jobControlSource` hook and are never inferred from process hooks. Before an
owned fatal signal or uncaught process failure is re-raised, SyTUI closes the
app and restores modes owned by the app. Borrowed native modes remain
caller-owned and require explicit native-session disposal after app cleanup.
Use `signalPolicy: "caller"` when an embedding process owns those policies.
An owned signal received during startup waits for the initial publication and
run handoff before retiring native output and restoring the terminal.

## Sources and state

`staticSource(element)` adapts one element, or a function that receives an
optional render context, into an `AppSource`. For stateful applications,
`createAppSource` owns the snapshot and subscription plumbing:

```tsx
import { createApp, createAppSource } from "sytui";
import { Text } from "sytui/ui";

interface State {
  readonly message: string;
}

const source = createAppSource<State>({
  initialState: { message: "ready" },
  render: (state, context) => (
    <Text text={`${state.message} (${context?.viewport.columns ?? 0} columns)`} tone="accent" />
  ),
});

const app = createApp({ source });
source.setState({ message: "connected" });

try {
  await app.run();
} finally {
  await app.close();
}
```

`setState` accepts a replacement state value. `updateState` accepts an updater
function and derives a replacement from the current state. Both operations
notify subscribers synchronously and are ignored after the source has been
disposed. The app closes and disposes its source at most once through the
normal lifecycle.

## Application takeover adapters

Applications can keep ownership of authentication, settings persistence, and external
tools while presenting their state through typed SyTUI contracts. The adapters
are deliberately inert: they do not read credentials, spawn an editor, open a
path, use the network, or install process handlers.

- `createSytuiAuthAdapter` exposes caller-owned signed-out, authenticating,
  signed-in, and error snapshots. `onAction` is optional; without it, login,
  logout, and cancellation fail closed. The adapter accepts only monotonic
  revisions and never carries tokens or secrets.
- `createSytuiSettingsSource` requires an application codec, validates every
  replacement before notifying subscribers, and provides immutable revisions.
  `createSytuiSettingsForm` adds bounded typed fields, reset, and an optional
  submit callback without owning persistence.
- `loadComponentRunnerHandle` validates one `ComponentRunnerArtifact` and
  returns a typed redacted result; its `artifactBytes` must be canonical
  standard base64 for the complete module bytes, and `artifactDigest` is the
  lowercase SHA-256 digest of those decoded bytes. The artifact exports a
  `createComponentRunner` (or default) factory and cannot be replaced with a
  caller closure. Bind the same record through the host policy's typed
  `trustedArtifact` field, then pass the successful handle to
  `createSytuiExtensionAdapter` with an execution gate. The adapter
  refuses malformed manifests, incompatible extension API ranges, unavailable
  required capabilities, and invalid host policy before worker startup. It
  accepts dispatch requests as canonical JSON text and rejects oversized
  frames before queueing or parsing them. It requires a fail-closed OS/process
  boundary and Node permission checks on a
  supported POSIX runtime; unsupported platforms and runtimes are refused
  before artifact evaluation. Artifact code has no Node built-in imports or
  filesystem, network, child-process, process, or environment authority. That
  restriction applies to artifact code only: the SyTUI host itself opens
  private runtime paths and spawns the isolated worker that executes it; those
  host operations are not authority granted to artifact code. This is a
  defence-in-depth trust boundary, not a formally verified sandbox, and it does
  not grant terminal authority. Manifest imports and scopes do not remove
  these restrictions.
- `createSytuiExternalEditorAdapter` validates a bounded UTF-8 request and
  returns a bounded completion receipt. Its required callback is an explicit
  caller-owned handoff; SyTUI never invokes a shell or editor binary.
- `runSytuiTransaction` returns a receipt for commit, rollback, or failure.
  Failed actions run the optional rollback callback, and callback failures
  cross the facade as redacted `SytuiError` values.

Use these contracts as bridges around application-owned implementations. A missing
handler, malformed snapshot, stale revision, or failed rollback is reported as
an explicit failure; it is never silently treated as success.

## UI catalogue

The `sytui/ui` entrypoint is the standard catalogue. Components are grouped
by the job they perform, but they share the same JSX, focus, action, semantic,
and responsive contracts:

- Layout and shell: `AppShell`, `ResponsiveShell`, `Stack`, `Sidebar`, `Navbar`,
  `Panel`, `Focusable`, `Box`, `Column`, `Row`, `Overlay`, `ScrollArea`, and
  `SplitPane`.
- Text and rich content: `Text`, `RichText`, `Markdown`, `CodeBlock`, `Diff`,
  `Transcript`, `LogViewer`, `Inspector`, `Chart`, `KeyboardLegend`, `Media`,
  `Image`, and `ThemePreview`.
- Forms and editing: `Input`, `Editor`, `DocumentEditor`, `Composer`, `Form`,
  `FormField`, `Button`, `Checkbox`, `Radio`, `RadioGroup`, `Switch`,
  `SecretInput`, `Select`, `Combobox`, and `SegmentedControl`.

`Composer` is the compact prompt surface: its editor and one-row action rail
remain together at 20, 40, and 80 columns. Use `attachments` for a bounded
caller-owned attachment/tool-adjacent slot; loading disables submit while
keeping the editor and stop action enabled, and pointer actions return focus to
the editor.

### Composer ownership and lifecycle

`Composer` is controlled by its caller. Pass `value` when the caller owns the
draft and rerenders it after edits; pass a `TextInputController` when the
caller wants retained draft, caret, selection, focus, and undo state. When both
are supplied, the controller snapshot supplies the editor value. Read the
current draft with `controller.snapshot.value` and clear it with
`controller.setValue("")`.

The default command IDs are `composer.submit` and `composer.cancel`. Override
them for the application's action map. `Control+Enter` and the send button
share the submit command. While `loading` is true, submit is disabled and the
stop button and `Escape` route to the cancel command. `Composer` does not run
the work or change lifecycle state; the action handler owns loading, error,
success, and cancel transitions. Pass asynchronous work an `AbortSignal`,
abort it on cancel, and ignore late completions with a request generation:

```ts
import { Composer, TextInputController, type ComposerStatus } from "sytui/ui";

type ComposerWork = (draft: string, signal: AbortSignal) => Promise<void>;

const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
let status: ComposerStatus = "idle";
let statusMessage: string | undefined;
let error: string | undefined;
let generation = 0;
let activeRequest: AbortController | undefined;

const sendMessage: ComposerWork = async (draft, signal) => {
  const response = await fetch("/chat", { method: "POST", body: draft, signal });
  if (!response.ok) throw new Error(`chat request failed (${response.status})`);
};

export const CHAT_ACTIONS = {
  "chat.send": (): void => {
    const draft = controller.snapshot.value;
    if (draft.trim().length === 0) {
      status = "error";
      statusMessage = "write a message before sending";
      error = statusMessage;
      return;
    }
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    const requestGeneration = ++generation;
    status = "loading";
    statusMessage = "sending...";
    error = undefined;
    void sendMessage(draft, request.signal).then(
      () => {
        if (request.signal.aborted || requestGeneration !== generation) return;
        activeRequest = undefined;
        status = "success";
        statusMessage = "sent";
        error = undefined;
        controller.setValue("");
      },
      (cause: unknown) => {
        if (request.signal.aborted || requestGeneration !== generation) return;
        activeRequest = undefined;
        status = "error";
        statusMessage = cause instanceof Error ? cause.message : "request failed";
        error = statusMessage;
      },
    );
  },
  "chat.cancel": (): void => {
    generation += 1;
    activeRequest?.abort();
    activeRequest = undefined;
    status = "idle";
    statusMessage = "cancelled";
    error = undefined;
    controller.setValue("");
  },
};

export function renderComposer() {
  return Composer({
    controller,
    showCancel: true,
    submitCommandId: "chat.send",
    cancelCommandId: "chat.cancel",
    status,
    ...(statusMessage === undefined ? {} : { statusMessage }),
    ...(error === undefined ? {} : { error }),
  });
}

// Pass CHAT_ACTIONS to createApp/runApp and call controller.dispose() on close.
```

Keep the controller alive for the workflow and dispose it when the workflow
closes. The [website chat guide](../../../docs/site/guides/website-chat.md) has a
complete copyable example and deterministic keyboard/pointer checks.

- Navigation and commands: `Breadcrumb`, `List`, `Table`, `Tabs`, `Tree`, `Menu`,
  `ContextMenu`, and `CommandPalette`.
- Overlays and feedback: `Dialog`, `Drawer`, `Popover`, `Alert`, `ConfirmDialog`,
  `Toast`, `ToastStack`, `Progress`, `StatusBar`, `StatusState`, `EmptyState`,
  `LoadingState`, `FailureState`, `Badge`, `Divider`, `Spinner`, `Meter`,
  `Pagination`, `Accordion`, and `Tooltip`.
- Agent workflow: `AgentStream`, `StructuredToolParts`, `ApprovalQueue`,
  `QuestionQueue`, `PromptCompletion`, `PromptHistory`, `PromptTools`, and
  `WhichKey`.
- Bounded data surfaces: `DataGrid`, `VirtualizedList`, and
  `createVirtualizedList` for keyed sources whose logical size can be much
  larger than the rendered viewport. `DataGridQueryResource` owns asynchronous
  query cancellation and retained page snapshots for `DataGrid`. `ThemePicker`
  is the catalogue theme selection surface.

Modal catalogue surfaces (`Dialog`, `Popover`, `CommandPalette`, and
`ConfirmDialog`) are opaque by default and use the active theme for their
background. Set `transparent: true` when an overlay intentionally reveals its
underlay; caller classes and typed paint can still override that default.

Every exported catalogue component has a corresponding props type. Controllers
are optional for static surfaces and provide retained selection, editing,
transcript, palette, dialog, or virtualization state when an app needs it.
The `sytui` root exports `createControllerSource`, action-handler types, and
theme helpers. The `sytui/ui` subpath exports catalogue controllers and action
helpers such as `ListController`, `TextInputController`,
`createActionBinding`, and `dispatchControllerAction`. The controller classes
are caller-owned; the facade does not create a second controller lifecycle.

Components accept normal JSX children plus their documented props. Prefer
semantic props such as `label`, `tone`, `selected`, `disabled`, and `items`
over terminal escape sequences or hand-built cursor movement. The catalogue
selects the renderer's terminal-safe representation and responds to the
resolved viewport and style environment.

For app-local components, `UIComponent<Props>` and `UIChild` are exported from
the root facade. Define a closed props interface so TypeScript catches
misspelled component options while JSX still normalizes child values.

```tsx
import type { UIElement } from "sytui";
import { AppShell, List, Panel, Stack, Text } from "sytui/ui";

export function View(): UIElement {
  return (
    <AppShell
      columns={80}
      label="example"
      navbar={<Text text="example" tone="accent" />}
      sidebar={
        <List
          label="sections"
          items={[{ id: "home", label: "home", selected: true }]}
          selectedId="home"
        />
      }
    >
      <Panel label="main">
        <Stack direction="column">
          <Text text="hello" />
        </Stack>
      </Panel>
    </AppShell>
  );
}
```

`Markdown` accepts bounded complete text, chunks, or a retained
`MarkdownController` for append-only streams. `CodeBlock` renders bounded
fenced code with an optional language label. `Transcript` accepts entries or a
retained `TranscriptController` and materializes only a bounded window.
`ToastStack` accepts a bounded `ToastQueueController` snapshot when an app needs
deduplicated, keyboard- and pointer-dismissable notifications. It owns one
system overlay and renders queued bodies in normal flow, keeping each retained
notice at its own geometry while keyboard and pointer dismissal share the same
stable item action. Queue overflow is reported as state instead of retaining
unbounded application memory. Wide stacks use a one-cell top-right inset;
narrow stacks fall back to full width. Independently authored `Toast` elements
remain overlays and are not repositioned by `ToastStack`.
`VirtualizedList` renders a bounded viewport from a keyed data source; use
`createVirtualizedList` when the list needs retained scroll or resize state.

For feature-specific recipes, limits, accessibility behavior, diagnostics, and
extension boundaries, see the [product guide](./product-guide.md). That guide
also lists every catalogue export and keeps the examples on the public roots.

### Controllers, actions, and tests

Keep stateful interaction in a headless controller and route keyboard and
pointer input through one action binding. The catalogue re-exports the
controllers needed by ordinary applications, while the root facade bridges
their notifications to an `AppSource`:

```tsx
import { createAppSource, createControllerSource } from "sytui";
import { createActionBinding, ListController, Text } from "sytui/ui";

const list = new ListController({
  items: [{ id: "ready", label: "ready" }],
});
const source = createControllerSource({
  source: createAppSource({
    initialState: null,
    render: () => <Text text="ready" />,
  }),
  controllers: { list },
});
const binding = createActionBinding({
  commandId: "list.activate",
  title: "activate list item",
});

void binding;
void source;
```

`SytuiControllerSource.listenerFailure` reports the first subscriber failure
as a redacted `SytuiError`. The failed subscriber is removed, so a throwing
consumer cannot crash a later controller notification or run repeatedly. Fix
the subscriber and subscribe it again after observing the diagnostic.

For a headless test, import the separate testing package root. It does not add
terminal ownership or a runtime dependency to the application:

```tsx
import { testRender } from "@sytui/testing";
import { Text } from "sytui/ui";

const renderer = testRender(() => <Text text="ready" />);
await renderer.user.keyboard("Enter");
renderer.dispose();
```

## Tailwind-like className utilities

Every catalogue component accepts the common `className` prop. It is a
terminal utility shorthand, not browser CSS or the Tailwind runtime. The
public facade does not create a DOM or apply a browser selector cascade. The
compiler validates the bounded vocabulary and lowers it to terminal layout,
paint, and interaction style before rendering. A stylesheet-aware integration
can use the separately exported `@sytui/core` cascade and Tailwind v4 theme
adapters; those inputs still require explicit matching, bounded values, and a
documented cell, rich, semantic, or diagnostic route. See the
[migration guide](./migration-guide.md#tailwind-v4-and-css-migration) for that
boundary.

```tsx
import { cx } from "sytui";
import { Panel, Text } from "sytui/ui";

export function Card() {
  return (
    <Panel className={cx("col gap-1 p-2 bg-surface border-border")} label="card">
      <Text className="fg-accent bold" text="SyTUI" />
      <Text className="fg-muted truncate" text="A bounded terminal surface" />
    </Panel>
  );
}
```

The built-in vocabulary is:

| Group    | Utilities                                                                                                                                                                                                                                                       |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout   | `row`, `col`, `grow`, `gap-N`, directional padding (`p-N`, `px-N`, `py-N`, `pt-N`, `pr-N`, `pb-N`, `pl-N`, `pbs-N`, `pbe-N`), `w-N`, `h-N`, `w-full`, `h-full`, `min-w-N`, `min-h-N`, `overflow-clip`, `overflow-hidden`, `overflow-scroll`, `overflow-visible` |
| Align    | `justify-start`, `justify-center`, `justify-end`, `justify-between`, `justify-around`, `justify-evenly`, `items-start`, `items-center`, `items-end`, `items-stretch`                                                                                            |
| Paint    | `opacity-N`, `rounded`, `rounded-N`, named `rounded-sm` through `rounded-full`, `fg-TOKEN`, `bg-TOKEN`, `border-TOKEN`                                                                                                                                          |
| Text     | `bold`, `font-bold`, `dim`, `inverse`, `italic`, `underline`, `text-left`, `text-center`, `text-right`, `text-start`, `text-end`                                                                                                                                |
| Behavior | `truncate`, `disabled`                                                                                                                                                                                                                                          |
| Motion   | `transition`, `transition-*`, `duration-*`, `delay-*`, `ease-*`, and bounded `animate-*` utilities through the native motion adapter                                                                                                                            |

`N` is a non-negative terminal-cell count for layout and radius utilities.
`opacity-N` uses an integer percentage from 0 through 100. `TOKEN` must be a
declared theme token or token alias. Supported variant prefixes are `focus:`,
`focus-within:`, `selected:`, `active:`, and `disabled:` for component state;
`mono:`, `ansi16:`, `ansi256:`, and `truecolor:` for color capability;
`mouse:` and `reduced-motion:` for host capability; and `@name:` for a named
style condition. Prefixes can be composed, for example
`focus-within:ansi256:border-brand`.

Active opacity below 100% requires an output route that composites PaintIR.
ANSI cell output fails closed before publication with
`SYTUI_STYLE_UNSUPPORTED_PROPERTY`: the terminal owns its default background
and may not reveal it, so alpha cannot be preblended safely. Use
`opacity-100` for ANSI output or choose a PaintIR compositor; this is not a
promise of browser CSS compositing. A typed `style.paint.opacity` override
applies after `className`.

```tsx
import { Panel } from "sytui/ui";

export function OpacityExamples() {
  return (
    <>
      <Panel className="opacity-50" label="PaintIR alpha" />
      <Panel
        className="opacity-50"
        style={{ paint: { opacity: 1 } }}
        label="ANSI-safe typed override"
      />
    </>
  );
}
```

Direct literal class names intentionally cover one or two utility bodies and a
small set of three-body forms. Use `cx` for longer or dynamically assembled
lists; it keeps those values on the runtime compiler boundary.

For a reusable card style, define a theme alias rather than repeating
terminal-specific colors in every component:

```tsx
import { cx, defineTheme } from "sytui";
import { Panel, Text } from "sytui/ui";

const theme = defineTheme({
  id: "console",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { surface: "black", text: "white", brand: "cyan" },
  utilityAliases: {
    card: "col gap-1 p-2 bg-surface border-brand",
  },
  glyphs: {},
});

const card = (
  <Panel className={cx("card")} label="status">
    <Text className="fg-brand bold" text="ready" />
  </Panel>
);
```

Named conditions are declared on the style object. This keeps responsive or
application-specific decisions explicit while retaining the same utility
compiler:

```tsx
<Panel
  className={cx("col gap-1 p-2", "@compact:p-1", "focus-within:border-brand")}
  style={{ conditions: ["compact"] }}
  label="details"
>
  <Text className="fg-text" text="details" />
</Panel>
```

Responsive catalogue components also add the bounded `narrow` or `wide`
condition from the live viewport. A short narrow viewport adds `compact` as
well. Caller conditions are retained and de-duplicated, so a component can
combine an application condition with a width-sensitive utility without
rebuilding its tree:

```tsx
<Checkbox className="@narrow:underline" label="keep visible" />
```

Use `responsiveConditions` or `withResponsiveStyle` when a custom component
needs the same policy. These helpers only add named conditions; they do not
change caller-owned layout values.

For explicit terminal colors, `assessStyleContrast` reports a deterministic
readability ratio. Terminal-default values remain host-owned and therefore
return a null ratio; malformed explicit literals also return a null ratio and
are marked unreadable, while unknown semantic names remain host-owned. State
recipes retain inverse, dim, or text markers when
color is unavailable, so focus, selection, hover, loading, and disabled states
remain distinguishable in monochrome and ASCII environments.

`style.utilities` is the equivalent array-or-string form for callers that
prefer a typed style object. When both `className` and `style.utilities` are
present, class utilities are compiled first and explicit style utilities are
compiled second. Unknown tokens, malformed values, alias cycles, and
unsupported capability variants fail at the public boundary; they are not
silently ignored.

Motion utilities use the same public `className` and `style.utilities` routes.
When an app starts through `createApp` or `runApp`, the facade supplies the
Rust-backed motion authoring adapter behind that boundary. It retains bounded
transition and animation intent without creating a browser loop or moving
clock, scheduling, or interpolation into application code. Direct imports from
`@sytui/host-node`, `@sytui/jsx`, and `@sytui/ui` remain for controlled host
integrations, not ordinary application code.

## Themes

Theme data is defined at the public facade and passed through `theme` options;
applications do not need to import a renderer theme type:

```ts
import { createThemeProvider, defineTheme, glyph } from "sytui";

const theme = defineTheme({
  id: "app",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { surface: "black", text: "white", muted: "bright-black", brand: "cyan" },
  tokenAliases: { accent: "brand" },
  utilityAliases: {
    card: "col gap-1 p-2 bg-surface border-brand",
  },
  glyphs: { marker: glyph("*", "+") },
});

const provider = createThemeProvider(theme);
const brand = provider.token("brand");
```

Pass the resulting `theme` in the options to `createApp` or `runApp`, for
example `createApp({ source, theme })`. `defineTheme` freezes the declarative
contract; `createThemeProvider` supplies typed token, alias, glyph, and recipe
references plus environment-aware compilation and resolution. For a literal
theme, the provider's `recipe` compile option is narrowed to that theme's
declared recipe names; a structural `SytuiTheme` remains open for adapters that
discover recipes at runtime.

Theme tokens are semantic names used by `fg-TOKEN`, `bg-TOKEN`, and
`border-TOKEN`; they keep component code independent of a particular terminal
color. `tokenAliases` point one semantic name at another. `utilityAliases`
define named, acyclic utility macros, so `className="card"` expands to the
same bounded utilities as its definition. Neither form is CSS, and neither
allows arbitrary selectors or browser Tailwind plugins.

## Starter generator

The `sytui/starter` subpath exposes `generateSytuiStarter` and its alias
`createSytuiStarter`. Both write a fixed, strict project file set to a new
empty directory and return the generated file list. They never install
packages, overwrite existing files, or publish anything:

```ts
import { generateSytuiStarter } from "sytui/starter";

generateSytuiStarter({ directory: "./my-terminal-app" });
```

The generated `src/app.tsx` uses only the public `sytui` and `sytui/ui`
entrypoints. It defines an inline semantic theme and extends it with
`withUIThemeGlyphs`, then composes a filled `AppShell`, overview/activity
`Tabs`, responsive `SplitPane` cards, and the compact `Composer`. One typed
add-task action is shared by keyboard and pointer routes; the Composer input is
attached with `createInputRef`, and the generated `src/main.tsx` passes the
source, actions, and theme to `runApp`. The generated app does not author
numeric scene IDs or manual controller subscriptions; the running app
discovers the attached input automatically. The generated test uses the local
deterministic `@sytui/testing` package and exercises accessible role/name
queries, keyboard tab/submit/Escape, pointer tab/submit, and 120x24/80x24/40x18/20x18
resizes, and the empty-task error without reproducing the facade attachment
registry or hard-coding scene coordinates. At 20 columns, its compact hint is
bounded while retaining left/right tab discoverability.
The template composes multi-token class names through the typed `cx` helper
and keeps visible Composer loading and failure states. Preserve both branches
when adapting the starter to asynchronous work so a packed consumer has a
useful state while work is pending and an actionable no-color failure surface.
The root `inputBinding` and `inputBindings` options remain available as
explicit advanced escape hatches for integration adapters that already own
scene identities; ordinary application code should use `createInputRef`.

Use the archive installation procedure in the [quickstart](./quickstart.md)
for a runnable app while the package is private.

## Advanced options

The root facade also exports `createSytuiRenderRoot`, theme and render option
types, terminal output resource profiles, terminal environment hints, action handlers, input
bindings, and typed SyTUI errors. These are for embedding and integration
work; use the smallest surface that meets the application need. In particular,
do not import host route, parser, writer, or session constructors into an app.
Those lower-level modules remain implementation details until a future public
contract says otherwise.

`SytuiResourceProfile` contains the terminal budgets enforced by this facade:
`outputBytes`, `terminalOperations`, and `writeBoundaries`. Runtime, extension,
and persistence budgets are owned by their respective host boundaries and are
not accepted as high-level terminal options.
