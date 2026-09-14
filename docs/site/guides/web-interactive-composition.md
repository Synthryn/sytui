# Web-style interactive composition

Compose a website-like screen from terminal-native surfaces: paint one Panel,
keep controls semantic, and let the application own state and commands. These
recipes use cells rather than browser pixels and keep the same view useful at
wide and narrow terminal widths.

## Paint a Panel around interactive children

Give the Panel a semantic theme and keep actions on child controls. The Panel
owns the painted surface; the Buttons keep their own focus, accessible names,
and command routes.

```tsx
/** @jsxImportSource sytui */

import type { UIElement } from "sytui";
import { defineTheme } from "sytui";
import { Button, Panel, Text } from "sytui/ui";

export const WEB_THEME = defineTheme({
  id: "web-console",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: {
    surface: "black",
    text: "white",
    muted: "bright-black",
    accent: "cyan",
    focus: "bright-cyan",
    border: "bright-black",
  },
  glyphs: {},
});

export function ProjectCard(): UIElement {
  return (
    <Panel className="col gap-1 p-1 bg-surface border-border" label="project card">
      <Text className="fg-accent bold" text="Project" />
      <Text className="fg-muted" text="main branch is ready" />
      <Button commandId="project.open" label="Open project">
        Open
      </Button>
      <Button commandId="project.build" label="Build project">
        Build
      </Button>
    </Panel>
  );
}
```

Pass `WEB_THEME` to `createApp` or the component test renderer. Register
`project.open` and `project.build` once in the application action map. Do not
put a second callback on a child just to support pointer input; the same
semantic command can receive keyboard and pointer routes.

## Control an Input and a CommandPalette

Keep the query controller with the workflow. The Input and palette read the
same snapshot, while the palette owns bounded filtering and reports explicit
ready, loading, or error states.

```tsx
/** @jsxImportSource sytui */

import type { UIElement } from "sytui";
import { CommandPalette, Input, Panel, TextInputController } from "sytui/ui";

type PaletteStatus = "ready" | "loading" | "error";

export function ControlledSearch({
  controller,
  columns,
  status = "ready",
}: {
  controller: TextInputController;
  columns: number;
  status?: PaletteStatus;
}): UIElement {
  const query = controller.snapshot.value;
  return (
    <Panel className="col gap-1 p-1 bg-surface border-border" label="command search">
      <Input controller={controller} label="search input" placeholder="Search commands" />
      <CommandPalette
        columns={columns}
        open
        items={[
          { id: "project.open", label: "Open project", commandId: "project.open" },
          { id: "project.build", label: "Build project", commandId: "project.build" },
        ]}
        query={query}
        label="project commands"
        queryLabel="command query"
        status={status}
        loadingLabel="loading project commands"
        errorLabel="project commands unavailable"
      />
    </Panel>
  );
}
```

`Input` is controlled by the caller-owned controller, and `query` is derived
from that snapshot on each render. Dispose the controller when the search
closes. Keep a visible `errorLabel` or a sibling `FailureState` instead of
hiding a failed request or treating an empty result as success.

Use a bounded status surface when the failed operation is outside the palette:

```tsx
/** @jsxImportSource sytui */

import type { UIElement } from "sytui";
import { FailureState, LoadingState, Text } from "sytui/ui";

type SearchStatus = "ready" | "loading" | "error";

export function SearchFeedback({
  status,
  message,
}: {
  status: SearchStatus;
  message?: string;
}): UIElement {
  if (status === "loading") return <LoadingState label="search status" message="Searching..." />;
  if (status === "error") {
    return (
      <FailureState
        label="search status"
        message="Search unavailable"
        description={message ?? "Try again or check the connection."}
      />
    );
  }
  return <Text label="search status" tone="success" text="Search ready" />;
}
```

Keep the diagnostic message bounded and actionable. A failure surface should
not expose a raw exception, claim that a request succeeded, or silently fall
back to a different command.

## Test the real pointer route

Use the public headless renderer for deterministic semantic interaction. Click
an accessibility-backed target and assert the command receipt, then exercise
the keyboard route against the same command ID.

```tsx
/** @jsxImportSource sytui */

import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";
import type { UIElement } from "sytui";
import { Button, Panel } from "sytui/ui";

function ProjectCard(): UIElement {
  return (
    <Panel label="project card">
      <Button commandId="project.open" label="Open project">
        Open
      </Button>
      <Button commandId="project.build" label="Build project">
        Build
      </Button>
    </Panel>
  );
}

const routes: string[] = [];
const renderer = createComponentTestRenderer(ProjectCard(), {
  actions: {
    "project.open": ({ inputRoute }): void => {
      routes.push(inputRoute);
    },
    "project.build": ({ inputRoute }): void => {
      routes.push(inputRoute);
    },
  },
  viewport: { columns: 80, rows: 12 },
});

try {
  const open = renderer.screen.getByRole("button", { name: "Open project" });
  const pointer = await renderer.user.clickTarget(open);
  assert.equal(pointer.ok, true);
  if (!pointer.ok) throw new Error("pointer route was not accepted");
  assert.equal(pointer.value.command?.commandId, "project.open");
  assert.equal(pointer.value.command?.inputRoute, "pointer");

  const enter = await renderer.user.keyboard("Enter");
  assert.equal(enter.ok, true);
  if (!enter.ok) throw new Error("keyboard route was not accepted");
  assert.equal(enter.value.command?.commandId, "project.open");
  assert.equal(enter.value.command?.inputRoute, "keyboard");
  assert.deepEqual(routes, ["pointer", "keyboard"]);
} finally {
  assert.equal(renderer.dispose().ok, true);
}
```

`clickTarget` sends a pointer event through hit testing; it is not a direct
callback invocation. Keep this check when pointer ownership is part of the
contract, and add a physical PTY check only when terminal parsing or lifecycle
restoration is the risk.

## Keep an overlay reachable while the layout changes

Use the measured column count to choose the compact form. A Drawer remains a
semantic menu when open, and `invokerId` gives the host a restoration target
when the surface closes.

```tsx
/** @jsxImportSource sytui */

import type { UIElement } from "sytui";
import { Button, Drawer, Panel, Stack, Text } from "sytui/ui";

export function ResponsiveNavigation({
  columns,
  open,
}: {
  columns: number;
  open: boolean;
}): UIElement {
  const narrow = columns < 40;
  return (
    <Panel className="col gap-1 p-1 bg-surface" label="workspace">
      <Text className="fg-accent bold" text="Workspace" />
      <Button id="navigation-invoker" commandId="navigation.toggle" label="Open navigation">
        Menu
      </Button>
      <Drawer
        columns={columns}
        rows={8}
        open={narrow && open}
        invokerId="navigation-invoker"
        label="navigation"
        side="left"
        size={24}
        motion="none"
      >
        <Stack className="col gap-1 p-1">
          <Button commandId="navigation.home" label="Home">
            Home
          </Button>
          <Button commandId="navigation.settings" label="Settings">
            Settings
          </Button>
        </Stack>
      </Drawer>
    </Panel>
  );
}
```

Render this view at 120 and 20 columns. At 20 columns, expose the toggle and
keep the Drawer open state in application state; at 120 columns, keep the
regular content visible and keep the Drawer closed and non-interactive. Test
the Drawer menu name, focus order, and close route instead of asserting pixel
coordinates.

## Capture the actual PTY at 120 and 20 columns

Headless frames prove cell semantics, not terminal ownership. For a real
capture, run the built app inside a POSIX PTY and set its dimensions before the
app starts. `script` is available on macOS and most POSIX systems, but its
flags differ:

```sh
# macOS / BSD script
script -q /tmp/sytui-120x20.log sh -c 'stty cols 120 rows 20; node dist/app.js'
script -q /tmp/sytui-20x20.log sh -c 'stty cols 20 rows 20; node dist/app.js'

# util-linux script (Linux)
script -qefc 'stty cols 120 rows 20; node dist/app.js' /tmp/sytui-120x20.log
script -qefc 'stty cols 20 rows 20; node dist/app.js' /tmp/sytui-20x20.log
```

Check the app's own viewport marker in each log and exit through its normal
command so terminal modes are restored. This is a PTY capture, not a pipe with
`COLUMNS` and `LINES` environment variables. The repository smoke suite also
exercises a real PTY and its resize/restore paths:

```sh
npm run build
npm --prefix examples/sytui-pty-smoke run test:node
```

If `script`, `expect`, and `node-pty` are unavailable, stop with a bounded
diagnostic that names the missing PTY primitive and remedy; do not silently
replace the check with piped output. Unsupported hosts can run the headless
checks, then defer the physical capture to a declared POSIX or ConPTY runner.

See [testing a terminal screen](testing.md) for the deterministic checks that
should run before this physical capture and [troubleshooting](../support/troubleshooting.md)
for fail-closed runtime remedies.
