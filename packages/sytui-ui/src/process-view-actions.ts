import { type UIActionBinding, View as NativeView, type UIElement, type UIKey } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { cells, fraction, mergeLayout } from "./component-helpers.ts";
import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import type { ProcessViewPartStyles, ProcessViewStatus } from "./process-view-model.ts";

export function controlsView(options: {
  readonly cancelCommandId: string;
  readonly cancelLabel: string;
  readonly controllerActive: boolean;
  readonly id: UIKey | undefined;
  readonly noColor: boolean;
  readonly partStyles: ProcessViewPartStyles | undefined;
  readonly processStatus: ProcessViewStatus;
  readonly restartCommandId: string;
  readonly restartLabel: string;
}): UIElement {
  const cancelDisabled =
    !options.controllerActive ||
    !["starting", "running"].includes(options.processStatus) ||
    options.processStatus === "stopping";
  const restartDisabled =
    options.controllerActive || !["exited", "failed", "cancelled"].includes(options.processStatus);
  const cancel = applyControlPart(
    Button({
      id: suffixedId(options.id, "cancel"),
      label: options.cancelLabel,
      commandId: options.cancelCommandId,
      disabled: cancelDisabled,
      bindings: controlBindings(
        options.cancelCommandId,
        `cancel ${options.cancelLabel}`,
        cancelDisabled,
        ["Control+C", "Escape"],
      ),
      children: Text({
        text: options.cancelLabel,
        tone: options.noColor ? "default" : cancelDisabled ? "muted" : "danger",
      }),
    }),
    options.partStyles,
    "cancel",
  );
  const restart = applyControlPart(
    Button({
      id: suffixedId(options.id, "restart"),
      label: options.restartLabel,
      commandId: options.restartCommandId,
      disabled: restartDisabled,
      bindings: controlBindings(
        options.restartCommandId,
        `restart ${options.restartLabel}`,
        restartDisabled,
        ["r"],
      ),
      children: Text({
        text: options.restartLabel,
        tone: options.noColor ? "default" : restartDisabled ? "muted" : "accent",
      }),
    }),
    options.partStyles,
    "restart",
  );
  return applyPartStyle(
    NativeView(
      cleanProps({
        children: [cancel, restart],
        id: suffixedId(options.id, "controls"),
        label: "process controls",
        style: mergeLayout(undefined, {
          direction: "row",
          width: fraction(1),
          height: cells(1),
          overflow: "clip",
        }),
        semantics: {
          role: "toolbar",
          name: "process controls",
          value: `${String(Number(!cancelDisabled) + Number(!restartDisabled))} available`,
        },
      }),
    ),
    options.partStyles?.controls,
  );
}

export function applyControlPart(
  element: UIElement,
  parts: ProcessViewPartStyles | undefined,
  name: "cancel" | "restart",
): UIElement {
  return applyPartStyle(applyPartStyle(element, parts?.control), parts?.[name]);
}

export function controlBindings(
  commandId: string,
  title: string,
  disabled: boolean,
  keys: readonly string[],
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title,
      disabled,
      keyboardRoutes: Object.freeze(
        keys.map((key) => Object.freeze({ keys: Object.freeze([key]) })),
      ),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
  ]);
}
