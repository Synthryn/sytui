# Responsive layout

## Put a screen in a shell

Start with a measured `AppShell`. Its catalogue layout responds to the
viewport in terminal cells, so application state does not need a browser-sized
breakpoint system.

```tsx
/** @jsxImportSource sytui */

import type { UIElement } from "sytui";
import { AppShell, List, Panel, Stack, Text } from "sytui/ui";

export function Dashboard({ columns }: { columns: number }): UIElement {
  return (
    <AppShell
      columns={columns}
      label="build dashboard"
      navbar={<Text className="fg-accent bold" text="builds" />}
      sidebar={<List label="sections" items={[{ id: "home", label: "Overview" }]} />}
    >
      <Stack className="col gap-1" direction="column">
        <Panel className="col gap-1 p-1" label="status">
          <Text text={`viewport: ${columns} columns`} />
          <Text className="fg-muted" text="The shell owns terminal layout." />
        </Panel>
      </Stack>
    </AppShell>
  );
}
```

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
- Keep labels and failure/empty states visible at 20 columns; do not rely on
  colour or horizontal clipping to communicate state.
- This recipe does not imply a browser CSS or pixel renderer. Tailwind
  responsive variants can be migrated only when the [compatibility
  reference](../reference/tailwind-compatibility.md) gives them a terminal
  route and the measured viewport/container evidence is supplied.

Next: add an app-owned resize assertion around this view before wiring remote
data.
