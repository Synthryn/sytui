# Navigation and overlays

## Share commands across navigation and overlays

Use catalogue items with stable IDs and command IDs. The same action registry
can receive keyboard and pointer routes, while the catalogue keeps focus and
semantic names visible.

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { CommandPalette, ConfirmDialog, Stack, Tabs } from "@sytui/react";
import { createActionRegistry } from "sytui/ui";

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

```tsx
import { ConfirmDialog, Dialog, Sheet, Text } from "@sytui/react";
import { DialogController } from "@sytui/controllers";

const controller = new DialogController({
  open: true,
  closeOnEscape: false,
  closeOnOutsideClick: true,
});
const dialog = (
  <Dialog
    controller={controller}
    dismissible={true}
    closeOnEscape={true}
    closeOnOutsideClick={false}
  >
    <Text text="Review changes" />
  </Dialog>
);

// These convenience surfaces opt into dismissal by default; set false to
// require an explicit action instead.
const sheet = (
  <Sheet open={true} dismissible={true}>
    <Text text="Filters" />
  </Sheet>
);
const confirmation = <ConfirmDialog open={true} dismissible={true} message="Delete it?" />;

void dialog;
void sheet;
void confirmation;
```

`Sheet` and `ConfirmDialog` default `dismissible` to `true`; pass
`dismissible: false` when their backdrop or cancel route must not close the
surface. Keep the controller policy and the rendered UI props aligned at the
application action boundary rather than assuming one changes the other.

## Anchor an editor Popover without reflow

Keep the invoker in the ordinary layout and give the Popover that stable ID as
both `anchorId` and `invokerId`. The Popover is an overlay, so opening it does
not move the button, sidebar, or the rest of the underlay. Collapse a sidebar
before the narrow workspace is measured, then pass the measured `columns` at
both ends of your supported range; the surface stays in the workspace instead
of forcing a reflow:

```tsx
import type { ReactElement } from "react";
import { Button, Editor, Overlay, Panel, Popover, Sidebar, Stack, Text } from "@sytui/react";
import { DialogController } from "@sytui/controllers";

export function AnchoredEditorPopover({
  columns,
  controller,
}: {
  columns: number;
  controller: DialogController;
}): ReactElement {
  return (
    <Stack direction="row" gap={1}>
      <Sidebar label="sections" width={24} expanded={columns >= 40} collapsedWidth={3}>
        <Text text="Nav" />
      </Sidebar>
      <Panel label="workspace">
        <Text text="Stable workspace" />
        <Button id="editor-invoker" commandId="editor.open" label="Edit details">
          Edit
        </Button>
        <Popover
          columns={columns}
          controller={controller}
          anchorId="editor-invoker"
          invokerId="editor-invoker"
          label="edit details"
          role="dialog"
          layer="modal"
          dismissible
          closeCommandId="editor.dismiss"
          style={{
            layout: { width: { kind: "cells", value: columns < 40 ? 16 : 32 } },
            interaction: { focusable: false },
          }}
        >
          <Overlay
            layer="modal"
            style={{
              layout: {
                direction: "row",
                width: { kind: "cells", value: columns < 40 ? 16 : 32 },
                height: { kind: "percent", basisPoints: 10000 },
              },
            }}
          >
            <Stack label="edit form">
              <Editor
                id="editor-input"
                label="Details"
                value="Draft"
                height={4}
                cancelCommandId="editor.dismiss"
              />
              <Button id="editor-cancel" commandId="editor.close" label="Cancel">
                Cancel
              </Button>
            </Stack>
            <Stack
              stacking="backdrop"
              semantics={{ role: "region", name: "dismiss edit details" }}
              bindings={[
                {
                  commandId: "editor.dismiss",
                  pointerRoutes: [{ gesture: "context", button: "secondary" }],
                },
              ]}
              style={{
                layout: {
                  width: { kind: "fraction", weight: 1 },
                  height: { kind: "percent", basisPoints: 10000 },
                },
                interaction: { pointerEvents: "auto", focusable: false },
              }}
            />
          </Overlay>
        </Popover>
      </Panel>
    </Stack>
  );
}

const controller = new DialogController({
  open: false,
  invokerId: "editor-invoker",
  focusableIds: ["editor-input", "editor-cancel"],
  dismissible: true,
  closeOnEscape: true,
  closeOnOutsideClick: true,
});

// The same application command handles keyboard Enter/Space and pointer click.
const openEditor = () => controller.open("editor-invoker");
const closeEditor = (reason: "close" | "escape" | "outside") => controller.dismiss(reason);
void AnchoredEditorPopover({ columns: 120, controller });
void openEditor;
void closeEditor;
```

The child `Overlay` keeps the anchored editor controls in the modal focus
scope; a bare Popover remains non-modal. Nested overlays size against the viewport,
not the surrounding Popover, so give both surfaces the same bounded workspace width.

Keep `open` in application state (or use the controller snapshot), call
`controller.open("editor-invoker")` from the invoker command, and render again
from that state. `Popover` is non-modal by default, so `layer="modal"` is
deliberate here: it gives the editor a focus trap. `dismissible` explicitly
publishes Escape and secondary-pointer routes; send those reasons to the same
controller close policy used by the Cancel button and the editor's
`cancelCommandId`. Keep the explicit close action (`close`) separate from
those dismissal reasons (`escape` and `outside`). When the surface closes, the
same invoker ID is the host's focus-restoration target. Collapse the sidebar at
20 columns, give the surface the remaining workspace width, and verify at 120
and 20 columns that the overlay stays inside that workspace while the visible
underlay placements are identical.

Terminal caveats:

- Keep one application command map; do not make keyboard and pointer handlers
  that can drift apart.
- Escape is the safe cancel route for pending key sequences and open overlays.
- A narrow terminal still needs a named, reachable toggle for drawer content;
  do not hide navigation behind colour alone.

Next: add one command-palette result and exercise its command through both
keyboard and pointer routes.
