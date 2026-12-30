import type { SytuiControllerInput } from "./input-binding.ts";

/**
 * Whether a key that moves up or down in a multiline box has nowhere to take the caret: then it is
 * not the field's and goes on to the app.
 */
export function leavesCaret(
  input: SytuiControllerInput,
  snapshot: Readonly<{
    value?: string;
    cursor?: number;
    selectionStart?: number;
    selectionEnd?: number;
  }>,
): boolean {
  if (input.kind !== "keyboard") return false;
  const up = input.key === "ArrowUp" || input.key === "PageUp";
  if (!up && input.key !== "ArrowDown" && input.key !== "PageDown") return false;
  // Without Shift the key also takes the caret out of a selection, which is a move.
  const selected = snapshot.selectionStart !== snapshot.selectionEnd;
  if (selected && !input.modifiers?.includes("shift")) return false;
  return snapshot.cursor === (up ? 0 : (snapshot.value?.length ?? 0));
}
