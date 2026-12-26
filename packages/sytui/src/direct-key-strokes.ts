import type { CommandContext } from "./core/interaction-shared.ts";
import type { NativeKey } from "./direct-event-records.ts";
import type { DirectInstance } from "./react/index.ts";

export const KEY_DOWN = Object.freeze({ capture: "onKeyDownCapture", bubble: "onKeyDown" });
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
