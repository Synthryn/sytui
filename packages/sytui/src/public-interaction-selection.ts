import { startInterval, type Timer } from "./runtime/timers.ts";
import type { SelectionInputDecision } from "./selection-paint.ts";
import { nativeSelectionStartAllowed } from "./host/interaction-native-hit-test.ts";
import type { InputInteractionHostOptions, InputMouseEvent } from "./host/index.ts";
import type { TextSelectionController } from "./controllers/index.ts";

export interface PublicSelectionPointerBridge {
  readonly decisions: WeakSet<object>;
  readonly onMouse: NonNullable<InputInteractionHostOptions["onMouse"]>;
  readonly onMouseAsync: NonNullable<InputInteractionHostOptions["onMouseAsync"]>;
  readonly onPointerContinuation: NonNullable<InputInteractionHostOptions["onPointerContinuation"]>;
}

const DRAG_SCROLL_MS = 50;

export function createPublicSelectionPointerBridge(
  controller: TextSelectionController,
  onMouse: InputInteractionHostOptions["onMouse"],
  onMouseAsync: InputInteractionHostOptions["onMouseAsync"],
  onSelectionChange: (decision: SelectionInputDecision) => void,
): PublicSelectionPointerBridge {
  const decisions = new WeakSet<object>();
  // A pointer held still past a scroll area's edge sends no events; this keeps it scrolling.
  let scrolling: Timer | undefined;
  const followDrag = (event: InputMouseEvent): void => {
    scrolling?.cancel();
    const step = (): boolean => {
      const { revision } = controller.snapshot;
      const more = controller.scrollDrag();
      if (controller.snapshot.revision !== revision)
        onSelectionChange({ event, handled: true, changed: true });
      return more;
    };
    if (!step()) return;
    scrolling = startInterval(
      () => {
        if (!step()) scrolling?.cancel();
      },
      DRAG_SCROLL_MS,
      { unref: true },
    );
  };
  const dispatchSelection = (event: InputMouseEvent): boolean => {
    // Rust decides whether a press may start selection; TS only forwards it.
    if (event.action === "press" && !nativeSelectionStartAllowed(event)) {
      decisions.add(event);
      return false;
    }
    const selected = controller.dispatchPointer(event);
    decisions.add(event);
    followDrag(event);
    if (selected.handled)
      onSelectionChange({ event, handled: selected.handled, changed: selected.changed });
    return selected.handled;
  };
  const dispatchMouse = (event: InputMouseEvent): boolean => {
    const customHandled = onMouse?.(event);
    if (customHandled === true) {
      return true;
    }
    return dispatchSelection(event);
  };
  const dispatchMouseAsync =
    onMouseAsync === undefined
      ? dispatchMouse
      : async (event: InputMouseEvent): Promise<boolean> => {
          const customHandled = await onMouseAsync(event);
          if (customHandled === true) return true;
          return dispatchSelection(event);
        };
  return Object.freeze({
    decisions,
    onMouse: dispatchMouse,
    onMouseAsync: dispatchMouseAsync,
    onPointerContinuation: (event: InputMouseEvent): boolean => {
      if (decisions.has(event)) return false;
      return dispatchSelection(event);
    },
  });
}
