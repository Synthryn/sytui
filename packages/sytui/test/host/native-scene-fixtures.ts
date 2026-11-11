import { View, type UIElement, type UIKey, type UIStyle } from "../../sytui-jsx/src/index.ts";
/** A focusable activation target built from the native `View` element. */
export function buttonView(
  options: Readonly<{ id: UIKey; label: string; commandId: string; style?: UIStyle }>,
): UIElement {
  return View({
    id: options.id,
    label: options.label,
    semantics: { role: "button", name: options.label },
    bindings: [
      {
        commandId: options.commandId,
        title: options.label,
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    style: {
      ...options.style,
      interaction: { focusable: true, ...options.style?.interaction },
    },
  });
}

/** A column container of native `View` children. */
export function stackView(
  options: Readonly<{ id: UIKey; style?: UIStyle; children: readonly UIElement[] }>,
): UIElement {
  return View({
    id: options.id,
    children: options.children,
    style: { ...options.style, layout: { direction: "column", ...options.style?.layout } },
  });
}
