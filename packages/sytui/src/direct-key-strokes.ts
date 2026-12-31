import type { CommandContext } from "./core/interaction-shared.ts";
import type { NativeKey } from "./direct-event-records.ts";
import type { DirectInstance } from "./react/index.ts";

export const KEY_DOWN = Object.freeze({ capture: "onKeyDownCapture", bubble: "onKeyDown" });
/** The capture phase alone: no handler has the bubble name. */
export const KEY_DOWN_CAPTURE = Object.freeze({ capture: "onKeyDownCapture", bubble: "" });
export const KEY_UP = Object.freeze({ capture: "onKeyUpCapture", bubble: "onKeyUp" });

/** Tab and `previous` walk forward and back, as does Shift+Tab; null for any other stroke. */
export function tabDirection(input: NativeKey): "forward" | "back" | null {
  if (input.phase === "release") return null;
  const key = input.key.toLowerCase();
  if (input.modifiers.length === 0) {
    return key === "tab" ? "forward" : key === "previous" ? "back" : null;
  }
  const shift = input.modifiers.length === 1 && input.modifiers[0] === "shift";
  return shift && key === "tab" ? "back" : null;
}

/** The arrows, which move from the focused element, and Enter and Space, which press it. */
const POINTING: ReadonlySet<string> = new Set([
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "enter",
  " ",
  "space",
]);

/** A stroke that walks from or presses the focused element, so it shows where that is. */
export function pointsAtFocus(input: NativeKey): boolean {
  return (
    tabDirection(input) !== null ||
    (input.modifiers.length === 0 && POINTING.has(input.key.toLowerCase()))
  );
}

/** A date part, a spin button or a slider: the value keys are about it. */
export function takesValueKeys(target: DirectInstance): boolean {
  return target.props.role === "spinbutton" || target.props.role === "slider";
}

/** Whether `key` goes into a text field at `target`, so it does not show keyboard focus moving. */
export function typesInto(target: DirectInstance | undefined, key: string): boolean {
  return target?.kind === "input" && key.toLowerCase() !== "tab";
}

/** `published` with the focus and modal scope a key pressed now would meet. */
export function contextAt(
  published: CommandContext,
  focusedNodeId: CommandContext["focusedNodeId"],
  modalScopeId: CommandContext["modalScopeId"],
): CommandContext {
  if (focusedNodeId === published.focusedNodeId && modalScopeId === published.modalScopeId) {
    return published;
  }
  return { ...published, focusedNodeId, modalScopeId, focusScopeId: modalScopeId ?? "root" };
}
