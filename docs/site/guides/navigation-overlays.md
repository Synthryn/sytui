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

## Compose dialog dismissal explicitly

`Dialog` has the safe UI default: `dismissible` is `false`. Its rendered Escape
and secondary-pointer routes appear only when the component opts in with
`dismissible: true`, or when `closeOnEscape` and `closeOnOutsideClick` are set
independently. A caller-supplied `bindings` value owns the rendered root
routes, so it replaces the generated dismissal binding.

`DialogController` has an independent default: `dismissible` is `true`, which
defaults both `closeOnEscape` and `closeOnOutsideClick` to `true`. That
headless policy controls `dismiss` and `dispatch`; it does not create rendered
keyboard or pointer routes. Add the UI props when composing the controller
with a view:

```ts
import { DialogController } from "@sytui/controllers";
import { ConfirmDialog, Dialog, Sheet, Text } from "sytui/ui";

const controller = new DialogController({
  open: true,
  closeOnEscape: false,
  closeOnOutsideClick: true,
});
const dialog = Dialog({
  controller,
  dismissible: true,
  closeOnEscape: true,
  closeOnOutsideClick: false,
  children: Text({ text: "Review changes" }),
});

// These convenience surfaces opt into dismissal by default; set false to
// require an explicit action instead.
const sheet = Sheet({ open: true, dismissible: true, children: Text({ text: "Filters" }) });
const confirmation = ConfirmDialog({ open: true, dismissible: true, message: "Delete it?" });

void dialog;
void sheet;
void confirmation;
```

`Sheet` and `ConfirmDialog` default `dismissible` to `true`; pass
`dismissible: false` when their backdrop or cancel route must not close the
surface. Keep the controller policy and the rendered UI props aligned at the
application action boundary rather than assuming one changes the other.

Terminal caveats:

- Keep one application command map; do not make keyboard and pointer handlers
  that can drift apart.
- Escape is the safe cancel route for pending key sequences and open overlays.
- A narrow terminal still needs a named, reachable toggle for drawer content;
  do not hide navigation behind colour alone.

Next: add one command-palette result and exercise its command through both
keyboard and pointer routes.
