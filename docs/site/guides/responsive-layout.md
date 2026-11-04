# Responsive layout

## Reserve space for fixed-size children

Auto-sized rows and columns reserve their children's fixed dimensions before
placing following siblings. A fixed flex basis takes precedence on the flow
axis, and min/max constraints bound that contribution. Keep the parent
unconstrained when it should grow with its controls; a fixed parent size is a
separate constraint, not a substitute for automatic content sizing.

## Build a responsive navigation drawer

`AppShell` keeps the sidebar visible from 40 columns up. Below 40 columns it
uses a controlled drawer by default. Keep its state and two command handlers in
the app; the generated toggle and a Cancel button use the same keyboard and
pointer routes, while Escape and the drawer backdrop use the close command.

```tsx
import { useSyncExternalStore, type ReactElement } from "react";
import { AppShell, Button, Stack, Text, useRenderContext } from "@sytui/react";

function createStore<State>(initialState: State) {
  let state = initialState;
  const listeners = new Set<() => void>();
  const store = {
    getSnapshot: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    updateState(update: (current: State) => State): void {
      state = update(state);
      for (const listener of listeners) listener();
    },
  };
  return store;
}

interface NavigationState {
  readonly drawerOpen: boolean;
}

export const store = createStore<NavigationState>({ drawerOpen: false });

export function Navigation(): ReactElement {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { viewport } = useRenderContext();
  const columns = viewport.columns;
  return (
    <AppShell
      columns={columns}
      rows={viewport.rows}
      label="workspace"
      className="w-full"
      navbar={<Text text="Workspace" />}
      sidebarLabel="nav"
      sidebarWidth={24}
      sidebarOpen={state.drawerOpen}
      sidebarToggleCommandId="navigation.drawer.toggle"
      sidebarCloseCommandId="navigation.drawer.close"
      sidebar={
        <Stack direction="column" gap={1}>
          <Text text="Projects" />
          {columns < 40 ? (
            <Button commandId="navigation.drawer.close" label="close nav">
              Cancel
            </Button>
          ) : null}
        </Stack>
      }
    >
      <Text text={columns < 40 ? "Workspace" : "Workspace overview"} />
    </AppShell>
  );
}

export const actions = {
  "navigation.drawer.toggle": (): void => {
    store.updateState((state) => ({ ...state, drawerOpen: !state.drawerOpen }));
  },
  "navigation.drawer.close": (): void => {
    store.updateState((state) => (state.drawerOpen ? { ...state, drawerOpen: false } : state));
  },
};
```

The generated `open nav` button owns Enter/Space and primary-click routes for
`navigation.drawer.toggle`. The modal drawer keeps focus inside while open;
Escape, an outside click, and Cancel all dispatch
`navigation.drawer.close`. Host `<Navigation />` with `createReactApp({ element, actions })`
at the terminal entry point. At 20 columns the sidebar is a closed-by-default drawer;
at 80 and 120 it remains a persistent sidebar and the narrow toggle is absent.

Render the same source at 20, 80, and 120 columns. Confirm open/close through
both input routes and keep navigation reachable without a browser breakpoint
system.

## Add live responsive conditions to custom styles

`responsiveConditions` derives the bounded conditions owned by the UI package
from a measured viewport. `withResponsiveStyle` preserves caller conditions and
adds the current `narrow`, `wide`, and (when the viewport is short) `compact`
conditions without duplicates:

```tsx
import type { ReactElement } from "react";
import { Panel, Text } from "@sytui/react";
import { responsiveConditions, withResponsiveStyle } from "sytui/ui";

export function ResponsiveStatus({
  columns,
  rows,
}: {
  columns: number;
  rows: number;
}): ReactElement {
  const viewport = { columns, rows };
  const conditions = responsiveConditions(viewport);
  const style = withResponsiveStyle({ conditions: ["dashboard"] }, viewport);
  return (
    <Panel className="@narrow:underline" label="status" style={style}>
      <Text text={`conditions: ${conditions.join(", ")}`} />
    </Panel>
  );
}
```

At 20 columns the conditions include `narrow`; at 40 columns the wide branch
is active. A 20-column viewport with four rows also includes `compact`. These
are terminal-cell conditions, not browser pixels. A component that omits
`columns` can use the same live viewport through the catalogue's responsive
boundary; do not cache a width-derived style across resize events.

Validate the same view at representative cell widths. A headless render keeps
this check deterministic:

```sh
npm run build
npm --prefix examples/sytui-showcase run test
```

For an app-owned test, render `Dashboard` at 20, 40, 80, and 120 columns and
assert labels and actions, not browser pixel coordinates. `ResponsiveShell`
is the catalogue alternative when the narrow form should stack content or use
a controlled drawer. `AppShell` switches navigation to its controlled drawer
below 40 columns; keep the drawer state and its commands in application code.

Terminal caveats:

- Layout units are cells. `columns={40}` is not 40 CSS pixels.
- Fractional shares (flex growth, percentages) are solved exactly, then each
  edge rounds to the nearest cell with ties going to the higher cell. A shared
  edge is rounded once, so sibling widths sum to the parent, and padding,
  borders and gaps keep their whole-cell sizes at any fractional position.
- Keep labels and failure/empty states visible at 20 columns; do not rely on
  colour or horizontal clipping to communicate state.
- This recipe does not imply a browser CSS or pixel renderer. Tailwind
  responsive variants can be migrated only when the [compatibility
  reference](../reference/tailwind-compatibility.md) gives them a terminal
  route and the measured viewport/container evidence is supplied.

Next: add an app-owned resize assertion around this view before wiring remote
data.
