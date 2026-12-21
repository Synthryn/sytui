# Migrate an existing terminal UI

SyTUI is designed for applications that already have a state model, command
set, or terminal renderer. Keep domain logic and I/O in the application, then
replace one view and one interaction path at a time.

This guide is the complete migration path for the current supported contract.
SyTUI is pre-release (`0.1.0-alpha`); install it with
`npm i @synthryn/sytui react`. Start with the
[getting started](../getting-started.md), then use the [API guide](api.md) and the
[support matrix](../reference/stability.md) for the detailed contracts.

## The target boundary

Application code is one React tree started with `run` from `@synthryn/sytui`. It imports
components, `ThemeProvider`, `cx` and config helpers from `@synthryn/sytui`; the hooks of
the running app (`useApp`, `useRenderContext`, `useAction`); and, in test files only, `render` and `user` from
`@synthryn/sytui/testing`:

| Import                    | Use                                                    |
| ------------------------- | ------------------------------------------------------ |
| `@synthryn/sytui`         | `run`, components, themes, `cx`, keymaps, public types |
| `@synthryn/sytui/testing` | Deterministic tests only; never a runtime dependency   |

Do not import any other package for application code; the
implementation lives inside `@synthryn/sytui`. Do not construct a terminal writer, parser, raw-mode lease or
second renderer in the application. The path needs no browser, DOM or CSS
runtime. Configure the consumer project's `tsconfig.json` once:

```json
{
  "compilerOptions": {
    "strict": true,
    "jsx": "react-jsx",
    "jsxImportSource": "@synthryn/sytui",
    "module": "NodeNext",
    "moduleResolution": "NodeNext"
  }
}
```

These project settings apply to every TSX file; no source comment is needed.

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

| Runtime | Declared range                                       | Validated release cell                        | Remedy outside the cell                                                      |
| ------- | ---------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------- |
| Node.js | `>=22.22.1 <23 \|\| >=24.15.0 <25 \|\| >=26.0.0 <27` | Node `22.22.1` minimum; `22.23.2` also tested | Use Node.js 22.22.1+, 24.15+ or 26, then rebuild and rerun the packed smoke. |
| Bun     | `>=1.3 <2` for `@synthryn/sytui`                     | Bun `1.3.14`                                  | Use Bun 1.3.x with the same packed native artifact.                          |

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
[route matrix](../reference/stability.md#terminal-route-matrix) before depending on
mouse, bracketed paste, hyperlinks, graphics, or emulator-specific controls.

The packed checks are the reproducible installation proof:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm --dir packages/sytui run pack:check
pnpm --dir packages/sytui run runtime:smoke:node
pnpm --dir packages/sytui run runtime:smoke:bun
```

The last command requires Bun `1.3.14`. A PTY check is additional terminal
evidence; it does not replace deterministic tests or packed imports.

## React and removed framework adapters

React 19 is the only authoring model. Keep React components, hooks and the
React peer dependency when migrating a React application: install
`react@19.3.0`; the SDK pins `react-reconciler@0.34.0` and rejects incompatible
React/reconciler pairs. Start the tree with `run(<App />)`. React owns
authoring and component state; Rust owns layout, input, focus, scrolling and
rendering.

The experimental Vue and Solid packages have been removed from the package
graph, lockfile, showcase and CI. There is no compatibility shim to install.
Remove their adapter-specific JSX transforms, renderer roots and peer
dependencies, keep the application's state and domain services, and move only
the view and interaction boundary:

| Former pattern                      | Mapping                                                                       |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| Adapter renderer root or provider   | `run(<App />)`                                                                |
| Framework component import          | A component from `@synthryn/sytui`, or the HTML tag intrinsics                |
| Hook, ref, signal or reactive store | React `useState` / `useSyncExternalStore` over the existing store             |
| Component callback or DOM event     | The component's callback prop (`onPress`, `onChange`, `onSelectionChange`)    |
| Template/CSS class                  | Tailwind utilities in `className`, with theme tokens declared in `@theme`     |
| Framework effect cleanup            | A React effect cleanup; dispose caller-owned stores after `waitUntilExit()`   |
| Hand-maintained selected index      | `selectedKey` / `onSelectionChange` on `ListBox`, `Tabs`, `Select`, `Table`   |
| Full-string stream or eager table   | Keep the data in your layer and render the visible page in a `Table`          |
| Renderer-level test                 | `render` and `user` from `@synthryn/sytui/testing` with role and name queries |

## Before and after: application state and actions

The old view can remain a plain function while the migration is staged. This
before example is framework-neutral: it shows the state and domain action that
should survive, not an adapter API that can still be installed.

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

**After: the same state and action through the public components.**

```tsx
import { useSyncExternalStore } from "react";
import { Button, run } from "@synthryn/sytui";

interface State {
  readonly branch: string;
  readonly dirty: boolean;
}

let state: State = { branch: "main", dirty: true };
const listeners = new Set<() => void>();
const store = {
  getSnapshot: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  save: () => {
    state = { ...state, dirty: false };
    for (const listener of listeners) listener();
  },
};

function Repository() {
  const current = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <div className="flex flex-col gap-1 p-1 border border-border">
      <span>{`${current.dirty ? "* " : "  "}${current.branch}`}</span>
      <Button className="px-2 bg-primary text-primary-foreground" onPress={store.save}>
        Save
      </Button>
    </div>
  );
}

await run(<Repository />).waitUntilExit();
```

An existing store becomes a React component with `useSyncExternalStore`. `run`
owns the high-level lifecycle and process signals; an embedding that must keep
process signals sets `advanced.interrupts.signalPolicy: "caller"`. Do not nest
two terminal owners. New screens should keep their state in React.

## Before and after: commands and focus

Replace a terminal-loop `switch` and an integer selected index with a
collection component. Keyboard and pointer routes reach the same callback, and
the component owns focus, arrow-key navigation and typeahead.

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

**After: a `ListBox` with stable item keys.**

```tsx
import { useState } from "react";
import { ListBox, ListBoxItem, run } from "@synthryn/sytui";

const sessions = [
  { id: "one", label: "one" },
  { id: "two", label: "two" },
  { id: "locked", label: "locked" },
];

function SessionList() {
  const [opened, setOpened] = useState<string | undefined>(undefined);
  return (
    <div className="flex flex-col gap-1">
      <ListBox
        aria-label="sessions"
        items={sessions}
        disabledKeys={["locked"]}
        onAction={(key) => setOpened(String(key))}
      >
        {(session) => (
          <ListBoxItem className="px-1 data-[focus-visible]:underline">{session.label}</ListBoxItem>
        )}
      </ListBox>
      <span>{opened === undefined ? "nothing open" : `opened ${opened}`}</span>
    </div>
  );
}

await run(<SessionList />).waitUntilExit();
```

Domain identity lives in the item data and the item `id` (the key). Never infer
an application item from a scene coordinate or an accessibility node ID. A
disabled item keeps its identity and does not dispatch.

## Before and after: data

Large data must not rebuild an unbounded string or enumerate every row on each
repaint. Keep the collection in your data layer, render the visible page, and
let the component handle sorting state, selection and keyboard navigation:

```tsx
import { Cell, Column, Row, Table, TableBody, TableHeader, run } from "@synthryn/sytui";

const processes = [
  { id: "worker", name: "worker", cpu: "12%" },
  { id: "editor", name: "editor", cpu: "4%" },
];

function Output() {
  return (
    <div className="flex flex-col gap-1 overflow-y-auto">
      <span className="font-bold">processes</span>
      <Table aria-label="processes" onRowAction={() => undefined}>
        <TableHeader>
          <Column id="name" isRowHeader allowsSorting width={20}>
            name
          </Column>
          <Column id="cpu" allowsSorting width={8}>
            cpu
          </Column>
        </TableHeader>
        <TableBody items={processes}>
          {(process) => (
            <Row id={process.id}>
              <Cell>{process.name}</Cell>
              <Cell>{process.cpu}</Cell>
            </Row>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

await run(<Output />).waitUntilExit();
```

Pass the current page, not the whole source, and show an explicit loading,
empty or truncation state when a limit applies; never claim omitted content was
rendered in full.

## Tailwind v4 migration

`className` takes Tailwind v4 utilities compiled by the official Tailwind
compiler into style programs that the Rust engine evaluates. There is no DOM
and no browser CSS pixels; classes with no terminal meaning are dropped with a
diagnostic, and `strictUtilities: true` turns them into errors.

| Web habit                           | In SyTUI                                                               |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `display: flex`, `flex-direction`   | `flex flex-col`, `flex-row`, `gap-N`, `flex-1`, `items-*`, `justify-*` |
| Spacing and sizing in pixels or rem | `p-N`, `px-N`, `w-N`, `h-N`, `w-full`: N counts terminal cells         |
| Brand colors                        | `@theme` tokens, then `bg-TOKEN`, `text-TOKEN`, `border-TOKEN`         |
| `@media (min-width)`                | `sm:`, `md:` and the other breakpoints, measured in columns            |
| `:hover`, `:focus-visible`          | `hover:`, `focus-visible:`, or `data-[hovered]:` on components         |
| Dark mode                           | `dark:` with `ThemeProvider mode`                                      |
| Custom variants and design tokens   | `tailwind: { theme, customVariants }` option of `run`                  |

```tsx
import { Button, cx, run } from "@synthryn/sytui";

const theme = "@theme { --color-brand: #0088ff; }";

function Panel({ active }: { readonly active: boolean }) {
  return (
    <div
      className={cx(
        "flex flex-col gap-1 p-1 border border-border",
        active && "border-brand",
        "sm:flex-row",
      )}
    >
      <span className="text-brand font-bold">status</span>
      <Button className="px-2 bg-muted data-[hovered]:underline">open</Button>
    </div>
  );
}

await run(<Panel active />, { tailwind: { theme } }).waitUntilExit();
```

Browser-only styling (arbitrary CSS, selectors, shadows, transforms, fonts) has
no terminal meaning. Search the dropped-class diagnostic rather than
generalizing from the spelling, and keep labels and semantic cues useful on
plain, monochrome and remote routes.

### Cells and Kitty graphics

SyTUI prefers Kitty graphics: on a Kitty-graphics terminal (such as Kitty or
Ghostty) the Rust engine draws the graphical route, and any other terminal gets
the cell route with the same layout. `@synthryn/sytui/testing` runs the headless
session, so check the graphical route in a real terminal. Force a backend with
the `renderer` setting (`"auto"`, `"kitty"` or `"cell"`).

## Deterministic tests before PTY tests

For every migrated workflow, test the public path before enabling a physical
terminal route:

1. initial, loading, empty, error, disabled and narrow states;
2. keyboard and pointer activation reaching the same outcome;
3. semantic role, name, value and focus assertions;
4. Unicode, ASCII, no-color and resize behaviour;
5. cancellation and a rejected action;
6. a packed consumer import when the workflow crosses a package boundary.

Using the `SessionList` from the preceding example:

```tsx
import assert from "node:assert/strict";
import { ListBox, ListBoxItem } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";

const view = await render(
  <ListBox aria-label="sessions" onAction={() => undefined}>
    <ListBoxItem id="one">one</ListBoxItem>
    <ListBoxItem id="two">two</ListBoxItem>
  </ListBox>,
  { columns: 20, rows: 8 },
);
try {
  assert.ok(view.getByRole("listbox", { name: "sessions" }));
  await view.user.keyboard("{Tab}{ArrowDown}{Enter}");
  await view.user.press(view.getByRole("option", { name: "two" }));
  await view.user.resize(10, 8);
  assert.match(view.frame(), /two/u);
} finally {
  await view.unmount();
}
```

The example tests rendering and input routing without owning a terminal. Run
the same scenario through the PTY smoke only after the deterministic test is
green. PTY evidence covers terminal ownership and restoration; it does not
replace semantic or packed-consumer coverage.

## Migration checklist

- [ ] Remove Vue/Solid adapters, renderer roots, transforms and peer dependencies.
- [ ] Set `jsxImportSource: "@synthryn/sytui"` and start the tree with `run`.
- [ ] Keep application state, services, subscriptions and resources in the application.
- [ ] Replace terminal-loop switches with component callbacks and one failure policy.
- [ ] Replace hand-maintained focus indexes with collection components.
- [ ] Render the visible page of large data, never the whole source.
- [ ] Keep active table, tree and list content visible after resize and scroll.
- [ ] Use Tailwind utilities, `@theme` tokens and state variants for styling.
- [ ] Cover keyboard, pointer, semantic, narrow and fallback behaviour with `@synthryn/sytui/testing`.
- [ ] Pack and import the application with no workspace links or repository `dist` paths.
- [ ] Validate Node `22.22.1` (Unicode 17 minimum), Node `22.23.2`, and Bun `1.3.14` where the host runtime is used.
- [ ] Treat unsupported runtime, platform and artifact errors as actionable failures.
- [ ] Run PTY checks separately; do not claim physical route or performance support without evidence.
