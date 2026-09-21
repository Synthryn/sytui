import { type ControllerInput } from "@sytui/controllers";
import type { UIActionBinding } from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import { disableBindings } from "./component-helpers.ts";
import { actionBindings, selectionNavigationBindings } from "./component-utils.ts";
import type { VirtualizedListOptions } from "./virtualized-list.ts";

export function selectionRowBindings(
  key: string,
  label: string,
  focused: boolean,
): readonly UIActionBinding[] {
  return [
    ...actionBindings("selection.select", `select row ${key}`, false, ["Enter", " "], key),
    ...(focused ? selectionNavigationBindings(label, false) : []),
  ];
}

export function listBindings<Item>(
  options: VirtualizedListOptions<Item>,
  label: string,
): readonly UIActionBinding[] {
  const bindings =
    options.bindings ??
    Object.freeze([
      createActionBinding({
        commandId: "virtualization.scroll",
        title: `scroll ${label}`,
        keyboardRoutes: Object.freeze([
          Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
          Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        ]),
        pointerRoutes: Object.freeze([Object.freeze({ gesture: "scroll" as const, button: null })]),
      }),
    ]);
  return options.style?.interaction?.disabled === true
    ? (disableBindings(bindings) ?? [])
    : bindings;
}

export function dispatchScrollDelta(input: ControllerInput): number | undefined {
  if (input.kind === "keyboard") {
    if (input.key === "ArrowDown") return 1;
    if (input.key === "ArrowUp") return -1;
    return undefined;
  }
  if (input.kind === "pointer") {
    return input.gesture === "scroll" && Number.isSafeInteger(input.delta)
      ? input.delta
      : undefined;
  }
  return input.commandId === "virtualization.scroll" && Number.isSafeInteger(input.amount)
    ? input.amount
    : undefined;
}
