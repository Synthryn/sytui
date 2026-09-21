import { disableBindings } from "./component-helpers.ts";
import { dismissBindings } from "./component-utils.ts";
import type { AlertProps } from "./feedback-model.ts";

export function feedbackBindings(
  source: AlertProps["bindings"],
  dismissible: boolean,
  commandId: string,
  title: string,
  disabled: boolean,
): AlertProps["bindings"] {
  const bindings = source ?? (dismissible ? dismissBindings(commandId, title) : undefined);
  return disabled ? disableBindings(bindings) : bindings;
}
