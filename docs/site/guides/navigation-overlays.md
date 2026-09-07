# Navigation and overlays

## Share commands across navigation and overlays

Use catalogue items with stable IDs and command IDs. The same action registry
can receive keyboard and pointer routes, while the catalogue keeps focus and
semantic names visible.

```tsx
/** @jsxImportSource sytui */

import { CommandPalette, ConfirmDialog, Stack, Tabs, createActionRegistry } from "sytui/ui";

const actions = createActionRegistry();
actions.register("project.build", ({ inputRoute }) => {
  if (inputRoute === "keyboard" || inputRoute === "pointer") {
    // Run the application-owned build action here.
  }
});

const view = (
  <Stack direction="column">
    <Tabs label="sections" items={[{ id: "overview", label: "Overview", selected: true }]} />
    <CommandPalette
      open
      query="build"
      items={[{ id: "build", label: "Build project", commandId: "project.build" }]}
    />
    <ConfirmDialog open={false} label="confirm build" message="Start the build?" />
  </Stack>
);

void actions;
void view;
```

Validate route behavior with the deterministic testing package, then add a
physical PTY test only when terminal ownership or escape-sequence handling is
the risk:

```sh
npm --prefix examples/sytui-showcase run test
npm --prefix examples/sytui-pty-smoke run test:node
```

`List`, `Tree`, `Menu`, `ContextMenu`, `Breadcrumb`, and `Table` use the same
ID-and-command approach. `Dialog`, `Drawer`, `Popover`, `ConfirmDialog`, and
`CommandPalette` are closed and non-interactive when `open` is false. Modal
surfaces are opaque by default; set `transparent: true` only when revealing
the underlay is deliberate.

Terminal caveats:

- Keep one application command map; do not make keyboard and pointer handlers
  that can drift apart.
- Escape is the safe cancel route for pending key sequences and open overlays.
- A narrow terminal still needs a named, reachable toggle for drawer content;
  do not hide navigation behind colour alone.

See [Reference](../reference/index.md) for the public boundary. The detailed
keymap contract is `packages/sytui/docs/api.md` in the checkout.
