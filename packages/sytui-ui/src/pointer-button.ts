import type { UIElement } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { cells } from "./component-helpers.ts";
import { Button, Text } from "./controls.ts";

export function pointerButton(
  commandId: string,
  label: string,
  glyph: string,
  disabled: boolean,
): UIElement {
  return Button({
    label,
    commandId,
    disabled,
    style: {
      layout: {
        direction: "row",
        width: cells(1),
        height: cells(1),
        padding: 0,
        overflow: "clip",
      },
      interaction: { focusable: false },
    },
    bindings: [
      createActionBinding({
        commandId,
        title: label,
        disabled,
        keyboardRoutes: Object.freeze([]),
        pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
      }),
    ],
    children: Text({ text: glyph, tone: "muted", selectable: false }),
  });
}
