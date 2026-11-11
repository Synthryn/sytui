import { sameComposition } from "./text-input-composition.ts";
import type { TextInputSnapshot } from "./text-input.ts";
import { sameTextInputCaret, sameTextInputViewport } from "./text-input-viewport.ts";

/** Return whether a candidate text-input snapshot changes observable state. */
export function sameTextInputState(current: TextInputSnapshot, next: TextInputSnapshot): boolean {
  return (
    current.value === next.value &&
    current.cursor === next.cursor &&
    current.selectionStart === next.selectionStart &&
    current.selectionEnd === next.selectionEnd &&
    current.focused === next.focused &&
    sameTextInputCaret(current.caret, next.caret) &&
    sameTextInputViewport(current.viewport, next.viewport) &&
    current.canUndo === next.canUndo &&
    current.canRedo === next.canRedo &&
    current.disabled === next.disabled &&
    current.readOnly === next.readOnly &&
    sameComposition(current.composition, next.composition)
  );
}
