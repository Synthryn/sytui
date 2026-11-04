# Web-style interactive composition

Compose a website-like screen from terminal-native surfaces: paint one Panel,
keep controls semantic, and let the application own state and commands. These
recipes use cells rather than browser pixels and keep the same view useful at
wide and narrow terminal widths.

## Paint a Panel around interactive children

Give the Panel a semantic theme and keep actions on child controls. The Panel
owns the painted surface; the Buttons keep their own focus, accessible names,
and command routes.

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import type { ReactElement } from "react";
import { Button, Panel, Text } from "@sytui/react";
import { defineTheme } from "sytui";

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

export function ProjectCard(): ReactElement {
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

Pass `WEB_THEME` to `createReactApp` or the component test renderer. Register
`project.open` and `project.build` once in the application action map. Do not
put a second callback on a child just to support pointer input; the same
semantic command can receive keyboard and pointer routes.

## Control an Input and a CommandPalette

Keep the query controller with the workflow. The Input and palette read the
same snapshot, while the palette owns bounded filtering and reports explicit
ready, loading, or error states.

```tsx
import type { ReactElement } from "react";
import { CommandPalette, Input, Panel } from "@sytui/react";
import { TextInputController } from "sytui/ui";

type PaletteStatus = "ready" | "loading" | "error";

export function ControlledSearch({
  controller,
  columns,
  status = "ready",
}: {
  controller: TextInputController;
  columns: number;
  status?: PaletteStatus;
}): ReactElement {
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
import type { ReactElement } from "react";
import { FailureState, LoadingState, Text } from "@sytui/react";

type SearchStatus = "ready" | "loading" | "error";

export function SearchFeedback({
  status,
  message,
}: {
  status: SearchStatus;
  message?: string;
}): ReactElement {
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
import type { ReactElement } from "react";
import { Button, Panel, createRoot } from "@sytui/react";
import assert from "node:assert/strict";
import { createComponentTestRenderer } from "@sytui/testing";

function ProjectCard(): ReactElement {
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
const root = createRoot({
  actions: {
    "project.open": ({ inputRoute }): void => {
      routes.push(inputRoute);
    },
    "project.build": ({ inputRoute }): void => {
      routes.push(inputRoute);
    },
  },
});
root.render(<ProjectCard />);
const renderer = createComponentTestRenderer(root, {
  actionRegistry: root.actionRegistry,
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
import type { ReactElement } from "react";
import { Button, Drawer, Panel, Stack, Text } from "@sytui/react";

export function ResponsiveNavigation({
  columns,
  open,
}: {
  columns: number;
  open: boolean;
}): ReactElement {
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

## Capture the actual PTY at 20, 80, and 120 columns

Headless frames prove cell semantics, not terminal ownership. Use a real PTY
for cell-sized screenshots and input replay. This recipe uses the existing
VHS and FFmpeg tools; it adds no package dependency. Run from the repository
root with Node 22 and the repository dependencies installed:

```sh
mise exec node@22.23.2 -- npm run build
mise exec node@22.23.2 -- npm --prefix examples/sytui-pty-smoke run test:node
```

The PTY smoke test sends Enter and an SGR primary click to the same public
button, asserts `input keyboard` then `input pointer`, and verifies
terminal-mode restoration. Capture the three widths with VHS. VHS `Set Width`
and `Set Height` are pixels; `stty` below sets and checks the actual PTY grid
before the app starts. `env -u NO_COLOR` clears an inherited no-color override
so the sample theme is visible; preserve `NO_COLOR=1` when testing that policy.
Keep the grid check even if the font or padding changes.

```sh
capture_dir="$(mktemp -d "${TMPDIR:-/tmp}/sytui-pty-capture.XXXXXX")"
demo="$PWD/examples/sytui-pty-smoke/dist/program.js"
echo "Captures: $capture_dir"

for columns in 20 80 120; do
  gif="$capture_dir/sytui-$columns.gif"
  cat >"$capture_dir/sytui-$columns.tape" <<EOF
Require vhs
Require ffmpeg
Output "$gif"
Set Shell "bash"
Set FontFamily "JetBrainsMono Nerd Font"
Set FontSize 18
Set Width $((12 * columns + 32))
Set Height 600
Set Padding 16
Set Framerate 30
Set Theme "Catppuccin Mocha"
Hide
Set TypingSpeed 1ms
Type "stty cols $columns rows 24; stty size | grep -qx '24 $columns' || exit 1; before=\$(stty -g); env -u NO_COLOR TERM=xterm-256color COLORTERM=truecolor mise exec node@22.23.2 -- node '$demo'; status=\$?; after=\$(stty -g); test \$before = \$after || { echo terminal_modes_were_not_restored >&2; exit 1; }; test \$status -eq 0 || exit \$status; echo SYTUI_PTY_MODES_RESTORED:yes"
Enter
Sleep 1s
Show
Enter
Sleep 1s
Type "q"
Sleep 1s
EOF
  vhs "$capture_dir/sytui-$columns.tape"
  ffmpeg -loglevel error -y -ss 0.25 -i "$gif" \
    -frames:v 1 -update 1 "$capture_dir/sytui-$columns.png"
done
```

The captured frame should show `input keyboard` and its matching
`viewport 20x24`, `viewport 80x24`, or `viewport 120x24` marker. Open all three
PNGs and inspect their edges and state before using them as evidence. Keep
captures under `/tmp`, not in the repository. Record the command, Git revision,
Node/VHS versions, `TERM`, `COLORTERM`, whether `NO_COLOR` was unset, the
`stty size` value, and the capture source. The separate PTY test sends a raw
SGR primary click at the sample button (column 5, row 7; coordinates are
1-based) and asserts `input pointer`. This proves a VHS-rendered real-PTY
cell view plus an independently asserted pointer route, not native
terminal-emulator pixels, font rasterization, or window chrome. Use the
application's normal `q` exit; do not interrupt it with Ctrl-C. The shell
verifies that `stty -g` is unchanged after exit.

For another app, replace `demo` with its built entry point and use a visible
button coordinate plus an application state marker. Keep the repository PTY
test (or an equivalent deterministic test) asserting keyboard and pointer
state changes; a screenshot alone does not prove a click changed state. If VHS,
FFmpeg, or a usable PTY is unavailable, stop with the missing prerequisite and
remedy. Do not substitute piped output or claim native-emulator pixels.

See [testing a terminal screen](testing.md) for the deterministic checks that
should run before this physical capture and [troubleshooting](../support/troubleshooting.md)
for fail-closed runtime remedies.
