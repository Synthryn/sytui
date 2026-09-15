import type { InputKeyEvent, InputMouseEvent, NativeTextSelection } from "@sytui/host-node";
import type { ComponentTestOutput } from "./component-renderer-types.ts";
import type { TextSelectionController } from "@sytui/controllers";

export function selectionCallbacks(
  controller: TextSelectionController,
  markDirty: () => void,
): Readonly<{
  readonly onSelectionKey: (event: InputKeyEvent) => { readonly handled: boolean };
  readonly onSelectionPointer: (event: InputMouseEvent) => { readonly handled: boolean };
}> {
  return {
    onSelectionKey: (event) => {
      const result = controller.dispatchKeyboard(event);
      if (result.changed) markDirty();
      return result;
    },
    onSelectionPointer: (event) => {
      const result = controller.dispatchPointer(event);
      if (result.changed) markDirty();
      return result;
    },
  };
}

export function selectionRequest(
  controller: TextSelectionController,
): Readonly<{ readonly selection?: NativeTextSelection }> {
  const selection = controller.snapshot.selection;
  return selection === null ? {} : { selection };
}

export function selectionOutput(
  output: ComponentTestOutput,
  controller: TextSelectionController,
): ComponentTestOutput {
  return Object.freeze({ ...output, textSelection: controller.snapshot });
}

export function updateSelectionFrame(
  controller: TextSelectionController,
  frame: ComponentTestOutput["native"]["applied"]["nativeFrame"],
): void {
  if (frame !== undefined) controller.setFrame(frame);
}
