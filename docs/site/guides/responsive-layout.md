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

## Add live responsive conditions to custom styles

`responsiveConditions` derives the bounded conditions owned by the UI package
from a measured viewport. `withResponsiveStyle` preserves caller conditions and
adds the current `narrow`, `wide`, and (when the viewport is short) `compact`
conditions without duplicates:

```ts
import type { UIElement } from "sytui";
import { Panel, Text, responsiveConditions, withResponsiveStyle } from "sytui/ui";

export function ResponsiveStatus({ columns, rows }: { columns: number; rows: number }): UIElement {
  const viewport = { columns, rows };
  const conditions = responsiveConditions(viewport);
  const style = withResponsiveStyle({ conditions: ["dashboard"] }, viewport);
  return Panel({
    className: "@narrow:underline",
    label: "status",
    style,
    children: Text({ text: `conditions: ${conditions.join(", ")}` }),
  });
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
- Keep labels and failure/empty states visible at 20 columns; do not rely on
  colour or horizontal clipping to communicate state.
- This recipe does not imply a browser CSS or pixel renderer. Tailwind
  responsive variants can be migrated only when the [compatibility
  reference](../reference/tailwind-compatibility.md) gives them a terminal
  route and the measured viewport/container evidence is supplied.

Next: add an app-owned resize assertion around this view before wiring remote
data.
