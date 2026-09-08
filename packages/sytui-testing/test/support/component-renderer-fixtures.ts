import { Text, View, type UIElement } from "@sytui/jsx";

export function button(): UIElement {
  return View({
    bindings: [
      {
        actionId: 1n,
        commandId: "button.activate",
        keyboardRoutes: [{ keys: ["enter"] }],
        pointerRoutes: [{ button: "primary", gesture: "activate" }],
        title: "Activate",
      },
    ],
    id: 1n,
    semantics: { name: "Activate", role: "button" },
    style: { interaction: { focusable: true } },
  });
}

export function boundedButton(): UIElement {
  return View({
    bindings: [
      {
        actionId: 2n,
        commandId: "button.activate",
        pointerRoutes: [{ button: "primary", gesture: "activate" }],
        title: "Activate",
      },
    ],
    id: 2n,
    semantics: { name: "Activate", role: "button" },
    style: {
      interaction: { pointerEvents: "auto" },
      layout: {
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 10 },
      },
    },
  });
}

export function sourceElement(renderIndex: number, renderFailure: Error): UIElement {
  switch (renderIndex) {
    case 0:
      return Text({ text: "ok" });
    case 1:
      throw renderFailure;
    default:
      throw new Error("render fixture is missing");
  }
}

export function focusableButton(): UIElement {
  return View({
    id: 7n,
    semantics: { name: "Focus me", role: "button" },
    style: {
      interaction: { focusable: true },
      layout: {
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 10 },
      },
    },
  });
}

export function nativePanel(text: string, width: number): UIElement {
  return View({
    children: [
      View({
        children: [Text({ text })],
        id: 42n,
        semantics: { name: "Native panel", role: "button" },
        style: {
          interaction: { focusable: true },
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: width },
          },
        },
      }),
    ],
  });
}
