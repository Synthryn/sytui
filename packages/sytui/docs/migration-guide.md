# Migrate an existing terminal UI

SyTUI is designed for applications that already have a state model, command
catalogue, or terminal renderer. Keep domain logic and I/O in the application,
then replace one view and one interaction path at a time.

This guide is the complete migration path for the current supported contract.
The package set is private incubation software: every package is `0.0.0` and
is consumed from local packed archives rather than a registry. Start with the
[quickstart](./quickstart.md), then use the [API guide](./api.md) and the
[support matrix](../STABILITY.md) for the detailed contracts.

## The target boundary

Native JSX application code uses the `sytui` and `sytui/ui` entrypoints; React
application code uses `@sytui/react` with the same native `sytui` host. Advanced
headless integrations may use `@sytui/controllers`; development and test code
may use `@sytui/testing`:

| Import               | Use                                                            |
| -------------------- | -------------------------------------------------------------- |
| `sytui`              | `createReactApp`, `runReactApp`, actions, themes, public types |
| `sytui/ui`           | TSX components and catalogue controllers                       |
| `@sytui/react`       | React 19 components, hooks, and renderer roots                 |
| `@sytui/controllers` | Headless controllers for advanced integrations                 |
| `@sytui/testing`     | Deterministic tests only; never a runtime dependency           |

Do not import `@sytui/core`, `@sytui/host-node`, `@sytui/jsx`, or `@sytui/ui`
from application runtime code. Those packages remain implementation owners
behind the public facade. Do not construct a terminal writer, parser, raw-mode
lease, or second renderer in the application.

Two authoring paths are supported: native sytui JSX and React via `@sytui/react`.
Neither path needs a browser, DOM, or CSS runtime. Native JSX does not require
an external component framework. Choose the matching project configuration:

| Authoring path                            | `jsx`         | `jsxImportSource` |
| ----------------------------------------- | ------------- | ----------------- |
| Native sytui JSX (`sytui` and `sytui/ui`) | `"react-jsx"` | `"sytui"`         |
| React via `@sytui/react`                  | `"react-jsx"` | `"@sytui/react"`  |

For native JSX, configure the consumer project's `tsconfig.json` once:

```json
{
  "compilerOptions": {
    "strict": true,
    "jsx": "react-jsx",
    "jsxImportSource": "sytui",
    "module": "NodeNext",
    "moduleResolution": "NodeNext"
  }
}
```

These project settings apply to every TSX file; no source comment is needed.
For React, use the React row's import source instead and follow the
[React SDK setup](#react-sdk-and-removed-framework-adapters) below. The remaining
examples use native JSX unless stated otherwise.

## Embedding a legacy ANSI pane

Embedding is a separate compatibility path from migration. An embedded child
process may write ANSI output into one bounded, isolated cell surface; native
code parses and sanitizes that output before a parent frame copies the visible
region. Child controls cannot write to the parent terminal, change its
lifecycle, or select its graphics capabilities. Resize, input, exit, and
cleanup remain explicit boundaries owned by the process and host adapters.

This keeps the legacy program's layout, state, and terminal semantics intact.
It is not a conversion to SyTUI components or semantic styling. Migrate a
panel when it needs SyTUI focus, commands, accessibility, or theme/restyling;
use embedding when preserving the existing pane is the smaller compatibility
step. Do not describe an embedded pane as a migrated or restyled application.
Bridge failures use the versioned `child_vt_surface` error contract (`0.1`);
only genuine cell-surface admission failures expose a `CellSurface` category.

## Runtime and package support

The package manifests and the native artifact contract are the authority for
runtime selection:

| Runtime | Declared range                    | Validated release cell                        | Remedy outside the cell                                                              |
| ------- | --------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------ |
| Node.js | `>=22.22.1 <23`                   | Node `22.22.1` minimum; `22.23.2` also tested | Use Node 22.22.1 or later in the 22.x line, then rebuild and rerun the packed smoke. |
| Bun     | `>=1.3 <2` for `@sytui/host-node` | Bun `1.3.14`                                  | Use Bun 1.3.x with the same packed native artifact.                                  |

Node is the required validation baseline for the TypeScript packages. Bun uses
the same Node-API native boundary; it has no alternate loader, polling loop,
renderer, or JavaScript fallback. Package engine ranges are not evidence that
an untested runtime or platform is release-supported.

The native package currently declares these artifact cells:

- macOS: `darwin-arm64`, `darwin-x64`;
- Linux: `linux-arm64-gnu`, `linux-x64-gnu`, `linux-arm64-musl`,
  `linux-x64-musl`;
- Windows: `win32-arm64`, `win32-x64`.

This is an implementation catalog, not a promise that every archive contains all
cells. Linux x64 glibc is required for CI/release availability; optional cells are
verified when included. Linux and macOS remain active qualification targets.
The runtime chooses exactly one available artifact for the current OS,
architecture, and Linux libc. A missing or corrupted artifact, or an incompatible cell, is not
repaired by selecting an older engine. The final runtime is Rust-backed;
migration-only TypeScript engine options are not an application compatibility
path.

## Unsupported runtime and artifact cells

Unsupported input fails closed with a redacted `SytuiError` summary. The public
facade preserves each admitted loader code without exposing artifact paths or
loader diagnostics. Use the error code and remedy rather than guessing from
`TERM`, an emulator name, or a runtime brand:

| Error                                    | Meaning                                                              | Remedy                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `SYTUI_NATIVE_ARTIFACT_INVALID`          | The selected artifact metadata or native result is malformed.        | Rebuild or install the complete native package and run it again.                                         |
| `SYTUI_NATIVE_API_UNSUPPORTED`           | The Node or Bun version is outside the declared native API range.    | Install a supported Node or Bun version, rebuild the package, and rerun the smoke.                       |
| `SYTUI_NATIVE_PLATFORM_UNSUPPORTED`      | No artifact is declared for the OS, architecture, or Linux libc.     | Use a declared artifact cell or build and package that cell through the native artifact workflow.        |
| `SYTUI_NATIVE_ARTIFACT_MISSING`          | The selected package does not contain its native binary.             | Build/pack the complete host closure; do not use a workspace link or partial archive.                    |
| `SYTUI_NATIVE_LOAD_FAILED`               | The binary, Node-API contract, or platform loader could not load it. | Verify the runtime, platform cell, checksum, and provenance, then rebuild or install a complete archive. |
| `SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED` | The selected binary does not match its authenticated checksum.       | Discard the incomplete archive and create a fresh packed artifact.                                       |

For a non-interactive pipe, `TERM=dumb`, or a route without proved optional
capabilities, SyTUI deliberately uses a control-free degraded profile. That is
a supported fallback, not an interactive PTY promise. Keep labels and state
visible so an application remains useful in the plain profile. Read the
[route matrix](../STABILITY.md#terminal-route-matrix) before depending on
mouse, bracketed paste, hyperlinks, graphics, or emulator-specific controls.

The packed checks are the reproducible installation proof:

```sh
npm ci
npm run build
npm --prefix packages/sytui run pack:check
npm --prefix packages/sytui-host-node run runtime:smoke:node
npm --prefix packages/sytui-host-node run runtime:smoke:bun
```

The last command requires Bun `1.3.14`. A PTY check is additional terminal
evidence; it does not replace deterministic tests or packed imports.

## React SDK and removed framework adapters

`@sytui/react` is the supported React 19 SDK. Keep React components, hooks,
renderer roots, and the React peer dependency when migrating a React application.
Set `jsx` to `"react-jsx"` and `jsxImportSource` to `"@sytui/react"` in
`tsconfig.json`. Install `react@19.3.0`; the SDK pins
`react-reconciler@0.34.0` and rejects incompatible React/reconciler pairs.
Use `createRoot` from `@sytui/react` and the native `sytui` host as shown in the
[React SDK guide](../../sytui-react/README.md). A root has no source bridge: `createReactApp` hosts it directly. React owns authoring and
component state; Rust still owns layout, input, focus, scrolling, and rendering.

The experimental Vue and Solid packages have been removed from the package
graph, lockfile, examples, and CI. There is no supported Vue/Solid compatibility
shim to install. Remove their adapter-specific JSX transforms, renderer roots,
and peer dependencies. Keep the application's state and domain services, and
move only the view and interaction boundary. The framework-neutral mappings
below apply when replacing those adapters or choosing the non-React SDK.

| Former pattern                       | First-party TSX mapping                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| Adapter renderer root or provider    | `runReactApp({ element, actions })` or caller-owned `createReactApp({ element, actions })`   |
| Framework component import           | Component from `sytui/ui`, such as `Panel`, `Text`, `List`, or `DataGrid`                    |
| Hook, ref, signal, or reactive store | React `useState`/`useSyncExternalStore`; an existing store embeds as a `NativeScreenSource`  |
| Component callback or DOM event      | A stable `commandId` plus one `actions` entry; keyboard and pointer routes share it          |
| Template/CSS class                   | Typed `className` utilities and semantic `style` values                                      |
| Framework effect cleanup             | `try/finally` around `app.run()` and `app.close()`; dispose caller-owned sources/controllers |
| Hand-maintained selected index       | `ListController`, `TabsController`, or another catalogue controller                          |
| Full-string stream or eager table    | `MarkdownController`, `TranscriptController`, `DataGrid` source, or `VirtualizedList`        |
| Renderer-level test                  | `@sytui/testing` `renderComponent`, semantic queries, and `renderer.user`                    |

Use the public roots in every replacement. Ordinary catalogue use can import
re-exported controllers from `sytui/ui`; import `@sytui/controllers` directly
only for headless advanced integrations.

## Before and after: application state and actions

The old view can remain a plain function while the migration is staged. This
before example is deliberately framework-neutral: it shows the state and
domain action that should survive, not an adapter API that can still be
installed.

**Before: retain the state model, replace only the rendering boundary.**

```ts
type LegacyState = { branch: string; dirty: boolean };

function renderLegacyStatus(state: LegacyState): string {
  return `${state.dirty ? "* " : "  "}${state.branch}`;
}

function saveLegacyState(state: LegacyState): LegacyState {
  return { ...state, dirty: false };
}
```

**After: the same state and action through public SyTUI imports.**

```tsx
import type { NativeScreenSource, UIActionContext } from "sytui";
import { Button, Panel, Text } from "sytui/ui";

interface State {
  readonly branch: string;
  readonly dirty: boolean;
}

let state: State = { branch: "main", dirty: true };
const listeners = new Set<() => void>();

const source: NativeScreenSource<State> = {
  getSnapshot: () => state,
  subscribe: (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  render: (current) => (
    <Panel label="repository">
      <Text>
        {current.dirty ? "* " : "  "}
        {current.branch}
      </Text>
      <Button commandId="repository.save" label="save">
        Save
      </Button>
    </Panel>
  ),
  dispose: () => listeners.clear(),
};

const actions = {
  "repository.save": (_context: UIActionContext): void => {
    state = { ...state, dirty: false };
    for (const listener of listeners) listener();
  },
};

export { actions, source };
```

A `NativeScreenSource` is the migration seam for an existing view: `getSnapshot`,
`subscribe`, `render` and `dispose`. Host it in the React application with
`createReactApp({ element: createElement(NativeSource, { source }), actions })`
(`NativeSource` is from `@sytui/react`), and use `runReactApp` when SyTUI should
own the high-level lifecycle and process signals. Use `createReactApp` when the
caller must own the surrounding lifecycle; do not nest two terminal owners. New
screens should keep their state in React instead of a `NativeScreenSource`.

## Before and after: commands and focus

Replace a terminal-loop `switch` and an integer selected index with stable
command IDs and a controller. An item command is routed by the same semantic
registry used by keyboard and pointer input.

**Before: application-owned index and route-specific callback.**

```ts
type LegacySession = { id: string; label: string };
let selectedIndex = 0;
const sessions: readonly LegacySession[] = [
  { id: "one", label: "one" },
  { id: "two", label: "two" },
];

function activateLegacySession(): string | undefined {
  return sessions[selectedIndex]?.id;
}
```

**After: public catalogue component and controller.**

```tsx
import type { NativeScreenSource, UIActionContext, UIElement } from "sytui";
import { dispatchControllerAction, List, ListController } from "sytui/ui";

interface Session {
  readonly id: string;
  readonly label: string;
  readonly commandId: "session.open";
  readonly disabled?: boolean;
}

const sessions: readonly Session[] = [
  { id: "one", label: "one", commandId: "session.open" },
  { id: "two", label: "two", commandId: "session.open" },
  { id: "locked", label: "locked", commandId: "session.open", disabled: true },
];
const controller = new ListController({
  items: sessions.map(({ id, label, disabled }) => ({
    id,
    label,
    ...(disabled === undefined ? {} : { disabled }),
  })),
});

const sessionListeners = new Set<() => void>();
const sessionSource: NativeScreenSource<null> & { invalidate(): void } = {
  getSnapshot: () => null,
  subscribe: (listener) => {
    sessionListeners.add(listener);
    return () => void sessionListeners.delete(listener);
  },
  render: () => <SessionList />,
  invalidate: () => {
    for (const listener of sessionListeners) listener();
  },
  dispose: () => sessionListeners.clear(),
};

let openedSessionId: string | undefined;
const openedRoutes: string[] = [];

type SessionActivation =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: string };

function activateSession(id: string): SessionActivation {
  const session = sessions.find((candidate) => candidate.id === id);
  if (session === undefined) return { ok: false, error: `session ${id} is missing` };
  if (session.disabled === true) return { ok: false, error: `session ${id} is disabled` };
  openedSessionId = session.id;
  return { ok: true, id: session.id };
}

const sessionActions = {
  "selection.next": (context: UIActionContext): void => {
    const result = dispatchControllerAction(controller, context);
    if (!result.ok) throw new Error(result.error.code);
    sessionSource.invalidate();
  },
  "session.open": (context: UIActionContext): void => {
    const result = dispatchControllerAction(controller, context);
    if (!result.ok) throw new Error(result.error.code);
    const session = sessions[result.value.snapshot.activeIndex];
    if (session === undefined) throw new Error("selected session is missing");
    const activated = activateSession(session.id);
    if (!activated.ok) throw new Error(activated.error);
    openedRoutes.push(context.inputRoute);
    sessionSource.invalidate();
  },
};

export function SessionList(): UIElement {
  return <List controller={controller} items={sessions} label="sessions" />;
}

export { openedSessionId, sessionActions, sessionSource };
```

The controller is caller-owned and can be tested without a terminal. The
handler admits the semantic action into the controller, then maps its returned
active index back to the domain item. Never infer an application item ID from a
`nodeId` or scene coordinate; keep domain identity in the item data.

## Before and after: bounded content and data

Large content must not rebuild an unbounded string or enumerate every row on
each repaint. Use the retained controllers and bounded source windows.

```tsx
import { cx, type UIElement } from "sytui";
import {
  DataGrid,
  Markdown,
  MarkdownController,
  Panel,
  Transcript,
  TranscriptController,
} from "sytui/ui";

const markdown = new MarkdownController();
markdown.append("# Result\n\n");
markdown.append("The answer is arriving one chunk at a time.");

const transcript = new TranscriptController({ maxEntries: 10_000 });
transcript.append({
  id: "tool-1",
  kind: "plain",
  role: "tool",
  content: "running tests",
});

const processes = [
  { id: "worker", name: "worker", cpu: "12%" },
  { id: "editor", name: "editor", cpu: "4%" },
];

export function Output(): UIElement {
  return (
    <Panel label="output" className={cx("col gap-1", "overflow-scroll")}>
      <Markdown controller={markdown} label="result" streaming />
      <Transcript controller={transcript} label="activity" />
      <DataGrid
        label="processes"
        columns={[
          { id: "name", label: "name", width: 20, sortable: true },
          { id: "cpu", label: "cpu", width: 8, align: "right", sortable: true },
        ]}
        rows={processes.map((process) => ({
          id: process.id,
          cells: { name: process.name, cpu: process.cpu },
        }))}
        sortColumnId="cpu"
        sortDirection="descending"
        sortCommandId="processes.sort"
        viewportColumns={80}
      />
    </Panel>
  );
}
```

For a source whose logical row count is larger than a bounded eager window,
use `DataGrid` with its `source` branch or `VirtualizedList` with a keyed
`VirtualListDataSource`. Both paths materialize only a bounded viewport. An
admitted limit produces a visible empty/loading/failure or truncation state;
it never claims that omitted content was rendered in full.

## Tailwind v4 and CSS migration

SyTUI supports a bounded Tailwind/CSS migration path. Keep component state and
commands in the application, then classify each style input against the
generated [compatibility reference](https://github.com/Synthryn/sytui/blob/dev/docs/site/reference/tailwind-compatibility.md).
`className` and typed `style` stay on the public `sytui`/`sytui/ui` boundary;
stylesheet-aware adapters may use the exported `@sytui/core` contract. None of
these paths create a DOM or promise browser CSS pixels.

### Class names and typed style

`className` is a typed, Tailwind-like terminal vocabulary. Use `cx` for
conditional composition and semantic theme tokens such as `bg-surface` or
`fg-accent`. `style.utilities` is the typed array-or-string alternative. A
typed `style` object expresses terminal layout, paint, interaction, and named
conditions; it does not make `rem`, font, grid, animation, or browser shadow
values executable.

```tsx
import { cx } from "sytui";
import { Panel, Text } from "sytui/ui";

export const status = (
  <Panel
    label="status"
    className={cx("col gap-1 p-1 bg-surface border-border", "@compact:p-1")}
    style={{ conditions: ["compact"] }}
  >
    <Text className="fg-accent bold" text="ready" />
  </Panel>
);
```

### CSS declarations, snapshots, and matched stylesheets

The core style boundary accepts a CSS declaration string or a serialized JSON
style snapshot through `inlineCss` (`inlineDeclarations` is the declaration
alias). A snapshot is JSON text, not a live object. It rejects accessors,
proxies, non-finite numbers, and prototype tricks before values enter the
cascade (adapter sketch):

```text
const fromCss = compileStyle({
  className: "p-2 bg-surface",
  inlineCss: "color: #0af; padding: 2c !important;",
});
const fromSnapshot = compileStyle({ inlineCss: '{"color":"#0af","padding":"2c"}' });
void fromCss;
void fromSnapshot;
```

`stylesheet` accepts the bounded stylesheet AST or source string, while
`matchedStylesheetRules` (also spelled `stylesheetRules` or `matchedRules`)
must contain the rules already matched by the owning adapter. SyTUI does not
inspect a UI tree to guess selector matches. Selector lists carry an explicit
`matchedArm`; nested rules require an `expandedSelector`; conditional rules
require typed `conditionEvidence`.

The integrated order is utility declarations, matched stylesheet rules, typed
style, then inline CSS. Every declaration can preserve its **origin**, **layer**,
selector **specificity**, bounded **source order**, and **important** marker.
Normal and important declarations use separate precedence matrices, so
`!important` is not "whatever string came last"; an inline important value
still wins over a lower origin. Equal-precedence ties use specificity and then
source order.

### `@theme`, `@utility`, variants, and arbitrary values

`parseTailwindTheme` admits bounded Tailwind v4 `@theme` variables and
`@utility` declarations. `compileTailwindUtilities` applies those values using
the same typed cascade and variant evaluator. Custom plugins are not arbitrary
JavaScript: an extension must be explicitly registered and bounded.

Variants read committed state, capability, viewport/container, or declared
conditions. Arbitrary values are parsed property-by-property and remain bound
by the StyleIR registry. An exact color may be `exact-cell`; opacity or rounded
paint may be `approximated-cell-fallback`; a responsive condition may be
`semantic-only`; a browser shadow, transform, or selector may be `unsupported`.
Search the generated reference rather than generalizing from the spelling.

### Cell and Kitty-rich routes

The portable result is cell-first `StyleIR`. Its `paint` (DeclaredStyleIR 0.5)
carries the typed richer intent (per-edge borders, radii, gradient, shadow,
opacity, typography) and an explicit `cellFallback` for a graphics-capable
route. A Kitty-capable host must still provide capability evidence; Kitty is not
inferred from `$TERM` and does not turn browser-only classes into terminal
styles. Test the cell fallback separately from a proved rich route, and keep
labels and semantic cues useful on plain, monochrome, and remote routes.

### Stable diagnostics

Unsupported values fail closed with a stable code, bounded source details, and a
remedy. Use `SYTUI_STYLE_UNKNOWN_UTILITY` for an unknown body,
`SYTUI_STYLE_INVALID_VARIANT` for malformed variant evidence,
`SYTUI_STYLE_UNSUPPORTED_PROPERTY` for a property with no safe route,
`SYTUI_STYLE_MAPPING_CELL_FALLBACK` for an explicit approximation,
`SYTUI_STYLE_INVALID_VALUE` for malformed CSS or typed data,
`SYTUI_STYLE_INVALID_VARIABLE` for a broken `var()` chain,
`SYTUI_STYLE_UNSUPPORTED_SYNTAX` for an unadmitted stylesheet form, and
`SYTUI_STYLE_LIMIT_EXCEEDED` when a bounded input is too large. Preserve the
diagnostic and remedy in tooling; never convert an unsupported row into a
silent no-op.

### Six migration fixtures

The repository's real migration corpus pairs these six Tailwind documentation
patterns while preserving class and style values: `responsive-card-profile`,
`dashboard-grid`, `form`, `modal`, `prose-table`, and
`arbitrary-values-and-inline-styles`. Run
`npm --workspace=@sytui/testing run test -- test/tailwind-migration-fixtures.test.ts`
before changing a migration adapter.

## Styling and terminal capabilities

Replace browser CSS and hard-coded ANSI numbers with semantic utilities. The
utility compiler is terminal styling with an explicit bounded cascade, not a
browser DOM or CSS-pixel engine. Use `cx` when composing more than two utility
tokens; its result is a typed class value that remains on the public facade
boundary. A statically non-whitespace first argument gives a non-optional
result; compositions made only from conditional values remain optional.

```tsx
import { cx } from "sytui";
import { Panel, Text } from "sytui/ui";

export const changes = (
  <Panel
    label="changes"
    className={cx("col gap-1", "p-1 bg-surface", "border-border", "focus-within:border-accent")}
  >
    <Text className="fg-muted dim">unstaged files</Text>
    <Text className="fg-success bold">3 added</Text>
    <Text className="fg-danger">1 deleted</Text>
  </Panel>
);
```

Use semantic tokens such as `fg-accent`, `bg-surface`, and `border-danger`.
Capability variants lower gracefully when the selected route cannot provide a
color depth or mouse mode. ASCII and `NO_COLOR` remain readable because state
is also conveyed by labels, layout, and emphasis.

## Deterministic tests before PTY tests

For every migrated workflow, test the public path before enabling a physical
terminal route:

1. initial, loading, empty, error, disabled, and narrow states;
2. keyboard and pointer activation of the same command;
3. semantic role, name, value, and focus assertions;
4. Unicode, ASCII, no-color, and resize behavior;
5. controller disposal and a rejected action;
6. a packed consumer import when the workflow crosses a package boundary.

Using `sessionSource`, `sessionActions`, `openedSessionId`, `openedRoutes`,
`sessions`, and `activateSession` from the preceding `SessionList` example,
the deterministic test harness is a development-only public package:

```ts
import { renderComponent } from "@sytui/testing";
const renderer = renderComponent(sessionSource, {
  actions: sessionActions,
  viewport: { columns: 20, rows: 8 },
});
try {
  const sessionsView = renderer.screen.getByRole("list", { name: "sessions" });
  const moved = await renderer.user.keyboard("j");
  const openedByKeyboard = await renderer.user.keyboard(" ");
  if (!moved.ok || !openedByKeyboard.ok) throw new Error("session list input was not accepted");
  const selectedSession = renderer.screen.getByRole("listitem", { name: "two" });
  const openedByPointer = await renderer.user.clickTarget(selectedSession);
  if (!openedByPointer.ok) throw new Error("session list pointer input was not accepted");
  if (sessionsView.role !== "list") throw new Error("session list role was not preserved");
  if (openedSessionId !== "two") throw new Error("the selected session did not open");
  if (!openedRoutes.includes("keyboard") || !openedRoutes.includes("pointer")) {
    throw new Error("keyboard and pointer did not share the selected domain command");
  }
  const disabledSession = sessions.find((session) => session.disabled === true);
  if (disabledSession === undefined) throw new Error("disabled session fixture is missing");
  const disabledView = renderer.screen.getByRole("listitem", { name: disabledSession.label });
  if (disabledView.node?.state.disabled !== true)
    throw new Error("disabled state was not rendered");
  const blocked = activateSession(disabledSession.id);
  if (blocked.ok || blocked.error !== `session ${disabledSession.id} is disabled`) {
    throw new Error("disabled session action was not rejected with its domain ID");
  }
  const ignored = await renderer.user.clickTarget(disabledView);
  if (!ignored.ok || ignored.value.handled) throw new Error("disabled pointer action was handled");
} finally {
  renderer.dispose();
}
```

The example tests rendering and input routing without owning a terminal. Run
the same scenario through the PTY smoke only after the deterministic test is
green. PTY evidence covers terminal ownership and restoration; it does not
replace semantic or packed-consumer coverage.

## Migration checklist

- [ ] Remove Vue/Solid adapters, renderer roots, transforms, and peer dependencies; retain React's equivalents when using `@sytui/react`.
- [ ] Choose native JSX (`jsxImportSource: "sytui"`) or React (`jsxImportSource: "@sytui/react"`) and use that path's public entrypoints with the native `sytui` host.
- [ ] Keep application state, services, subscriptions, and resources caller-owned.
- [ ] Replace terminal-loop switches with one command registry and one failure policy.
- [ ] Replace hand-maintained focus indexes with catalogue controllers.
- [ ] Use bounded controllers or source windows for large content.
- [ ] Keep active table, tree, and list content visible after resize and scroll.
- [ ] Use semantic utilities, aliases, and state/capability variants for styling.
- [ ] Cover keyboard, pointer, semantic, frame, narrow, and fallback behavior.
- [ ] Pack and import the application with no workspace links or repository `dist` paths.
- [ ] Validate Node `22.22.1` (Unicode 17 minimum), Node `22.23.2`, and Bun `1.3.14` where the host runtime is used.
- [ ] Treat unsupported runtime, platform, and artifact errors as actionable failures.
- [ ] Run PTY checks separately; do not claim physical route or performance support without evidence.
