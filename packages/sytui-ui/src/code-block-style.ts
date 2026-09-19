import type { UIActionBinding } from "@sytui/jsx";

import { cells, fraction } from "./component-helpers.ts";

export function copyBinding(
  commandId: string,
  label: string,
  disabled: boolean,
): readonly UIActionBinding[] {
  return [
    Object.freeze({
      commandId,
      title: `copy ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+C"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ];
}

export function mergeCodeBindings(
  source: readonly UIActionBinding[] | undefined,
  defaults: readonly UIActionBinding[],
): readonly UIActionBinding[] {
  const bindings = [...(source ?? [])];
  for (const binding of defaults) {
    if (!bindings.some((candidate) => candidate.commandId === binding.commandId)) {
      bindings.push(binding);
    }
  }
  return Object.freeze(bindings);
}

export function codeLineStyle(wrap: boolean) {
  return {
    layout: {
      direction: "row" as const,
      width: fraction(1),
      height: cells(1),
      overflow: wrap ? ("clip" as const) : ("scroll" as const),
      overflowX: wrap ? ("clip" as const) : ("scroll" as const),
    },
  };
}
