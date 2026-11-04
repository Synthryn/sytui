import type { InputModifier, InputMouseEvent } from "@sytui/host-node";
import type { CommandInvocation, KeyModifier } from "@sytui/core";
import { actionPointerForInvocation, type UIActionContext, type UIActionInput } from "@sytui/jsx";

type ActionPointer = NonNullable<UIActionContext["pointer"]>;

export function normalizedActionPointer(invocation: CommandInvocation): ActionPointer | undefined {
  return actionPointerForInvocation(invocation.pointer);
}

export function actionInput(
  invocation: CommandInvocation,
  pointer: ActionPointer | undefined = normalizedActionPointer(invocation),
): UIActionInput {
  if (invocation.inputRoute === "pointer") {
    const gesture = invocation.gesture;
    return {
      button: pointerButton(invocation.button),
      gesture:
        gesture === "context" || gesture === "drag" || gesture === "scroll" ? gesture : "activate",
      kind: "pointer",
      ...(pointer === undefined ? {} : { pointer }),
    };
  }
  if (invocation.inputRoute === "programmatic")
    return { commandId: invocation.commandId, kind: "programmatic" };
  const sequence = invocation.sequence;
  return {
    key: invocation.key,
    kind: "keyboard",
    modifiers: invocation.modifiers,
    ...(sequence === undefined ? {} : { sequence }),
  };
}

export function actionContext(
  invocation: CommandInvocation,
  target: Readonly<{ readonly actionId: bigint; readonly nodeId: bigint }> | undefined,
  commandId: string,
  pointer: ActionPointer | undefined = normalizedActionPointer(invocation),
): UIActionContext {
  const inputRoute = invocation.inputRoute;
  const gesture = invocation.gesture;
  return Object.freeze({
    actionId: target?.actionId.toString(10) ?? invocation.actionId ?? "0",
    commandId,
    inputRoute,
    nodeId: (target?.nodeId ?? invocation.targetId ?? 0n).toString(10),
    ...(invocation.key === undefined ? {} : { key: invocation.key }),
    ...(inputRoute === "keyboard" ? { modifiers: invocation.modifiers } : {}),
    ...(inputRoute === "pointer"
      ? {
          button: pointerButton(invocation.button),
          ...(gesture === undefined ? {} : { gesture }),
          ...(pointer === undefined ? {} : { pointer }),
        }
      : {}),
  });
}

export function mouseGesture(event: InputMouseEvent): "activate" | "context" | "drag" | "scroll" {
  if (event.action === "wheel") return "scroll";
  if (event.action === "move") return "drag";
  return event.button === "secondary" ? "context" : "activate";
}

function pointerButton(value: unknown): "auxiliary" | "primary" | "secondary" | null {
  return value === "auxiliary" || value === "secondary" || value === "primary" ? value : null;
}

export function modifierToCoreModifier(value: InputModifier): KeyModifier | null {
  if (value === "super" || value === "hyper") return null;
  return value === "ctrl" ? "control" : value;
}

/**
 * Registry misses a handler may still serve: none registered, or a key only the
 * authored keymap routes, which has no scene binding to match. Like the app host,
 * the caller then runs the registered handler by command id.
 */
export function isRegistryMiss(code: string, pointer: unknown): boolean {
  return (
    code === "action-handler-missing" || (code === "action-not-found" && pointer === undefined)
  );
}
