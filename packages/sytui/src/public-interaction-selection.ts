import { startInterval, type Timer } from "./runtime/timers.ts";
import type { SelectionInputDecision } from "./selection-paint.ts";
import {
  nativeHitTestFor,
  nativeSelectionStartAllowed,
} from "./host/interaction-native-hit-test.ts";
import type { InputInteractionHostOptions, InputMouseEvent } from "./host/index.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import type { TextSelectionController } from "./controllers/index.ts";
import type { TextSelectionPointerInput } from "./controllers/text-selection-snapshot.ts";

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
  elements?: Pick<DirectInputHooks, "pressKeepsText" | "selectableBoxes" | "selectionStarted">,
): PublicSelectionPointerBridge {
  const decisions = new WeakSet<object>();
  // A pointer held still past a scroll area's edge sends no events; this keeps it scrolling, and
  // has the selection painted where the last scroll put it once the button is up.
  let scrolling: Timer | undefined;
  const followDrag = (event: InputMouseEvent): void => {
    scrolling?.cancel();
    let { revision } = controller.snapshot;
    const step = (): boolean => {
      const more = controller.scrollDrag();
      const { revision: now } = controller.snapshot;
      // A frame that came since the last step can have moved a selection that is finished.
      if (now !== revision) onSelectionChange({ event, handled: true, changed: true });
      revision = now;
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
  /** Whether the last press was on text in a box that it also presses, and nothing was selected then. */
  let onBox = false;
  let idle = true;
  const dispatchSelection = (event: InputMouseEvent): boolean => {
    let input: TextSelectionPointerInput = event;
    if (event.action === "press") {
      // Rust refuses a press on whatever has a press handler and on no text; only the elements
      // tell a control from a box with text in it.
      const target = nativeHitTestFor(event)?.targetId;
      const allowed = nativeSelectionStartAllowed(event);
      onBox = !allowed && target !== undefined && elements?.pressKeepsText(target) === true;
      idle = !controller.active;
      const within =
        allowed || target === undefined ? [] : (elements?.selectableBoxes(target) ?? []);
      if (within.length > 0) input = { ...event, within };
      if (!allowed && !onBox && within.length === 0) {
        decisions.add(event);
        return false;
      }
    }
    const selected = controller.dispatchPointer(input);
    if (event.action === "press" && selected.handled) elements?.selectionStarted();
    // A click on a box presses it: the arrow keys and Escape stay with the app.
    if (event.action === "release" && onBox && idle && controller.snapshot.clicked) {
      controller.deactivate();
    }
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
