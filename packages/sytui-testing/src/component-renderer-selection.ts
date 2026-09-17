import type {
  InputKeyEvent,
  InputInteractionHost,
  InputParserEvent,
  InputMouseEvent,
  NativeFrameSnapshot,
  NativeTextSelection,
} from "@sytui/host-node";
import { DEFAULT_UNICODE_PROFILE } from "@sytui/core";
import type { ComponentTestOutput } from "./component-renderer-types.ts";
import type { TextSelectionController, TextSelectionFrame } from "@sytui/controllers";
import type { ComponentSemanticRender } from "./component-renderer-commit.ts";

type HostDispatchResult = Awaited<ReturnType<InputInteractionHost["dispatchAsync"]>>;

export function completeSelectionPointer(
  event: InputParserEvent,
  result: HostDispatchResult,
  dispatchedEvents: WeakSet<object>,
  onSelectionPointer: (event: InputMouseEvent) => { readonly handled: boolean },
): HostDispatchResult {
  if (
    !result.ok ||
    event.type !== "mouse" ||
    !selectionPointerContinuation(event.action) ||
    dispatchedEvents.has(event)
  ) {
    return result;
  }
  dispatchedEvents.add(event);
  const selected = onSelectionPointer(event);
  if (!selected.handled) return result;
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({ ...result.value, handled: true }),
  });
}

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
  // presentation-only update cancel the pointer lifecycle before move/release.
  if (controller.snapshot.dragging && sameSelectionFrame(controller.frame, frame)) return;
  controller.setFrame(frame);
}

function sameSelectionFrame(
  current: TextSelectionFrame | null,
  next: NativeFrameSnapshot,
): boolean {
  if (current === null) return false;
  if (
    current.unicodeProfile !== next.unicodeProfile ||
    current.columns !== next.columns ||
    current.rows !== next.rows ||
    current.spans.length !== next.spans.length
  ) {
    return false;
  }
  return current.spans.every((span, index) => {
    const candidate = next.spans[index];
    return (
      candidate !== undefined &&
      span.id === candidate.id &&
      span.row === candidate.row &&
      span.column === candidate.column &&
      span.width === candidate.width &&
      span.text === candidate.text &&
      span.selectable === (candidate.selectable !== false)
    );
  });
}

function selectionPointerContinuation(
  action: InputMouseEvent["action"],
): action is "cancel" | "move" | "release" {
  return action === "cancel" || action === "move" || action === "release";
}
