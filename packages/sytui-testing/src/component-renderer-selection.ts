import type { InputKeyEvent, InputMouseEvent, NativeTextSelection } from "@sytui/host-node";
import { DEFAULT_UNICODE_PROFILE } from "@sytui/core";
import type { ComponentTestOutput } from "./component-renderer-types.ts";
import type { TextSelectionController } from "@sytui/controllers";
import type { ComponentSemanticRender } from "./component-renderer-commit.ts";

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
  commit: Readonly<{
    readonly applied: Readonly<{
      readonly nativeFrame?: ComponentTestOutput["native"]["applied"]["nativeFrame"];
    }>;
  }>,
  semantic: Pick<ComponentSemanticRender, "unicodeProfile">,
): void {
  const frame = commit.applied.nativeFrame;
  if (frame === undefined) return;
  const profile = semantic.unicodeProfile ?? DEFAULT_UNICODE_PROFILE;
  if (frame.unicodeProfile !== profile) {
    throw new Error(
      `native selection frame Unicode profile ${frame.unicodeProfile} does not match ${profile}`,
    );
  }
  // A selection repaint returns a fresh native frame. Do not let that
  // presentation update cancel the pointer lifecycle before move/release.
  if (controller.snapshot.dragging) return;
  controller.setFrame(frame);
}
