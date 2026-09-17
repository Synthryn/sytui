import type { InputInteractionHostOptions, InputMouseEvent } from "@sytui/host-node";
import type { TextSelectionController } from "@sytui/controllers";

export interface PublicSelectionPointerBridge {
  readonly decisions: WeakSet<object>;
  readonly onMouse: NonNullable<InputInteractionHostOptions["onMouse"]>;
  readonly onMouseAsync: NonNullable<InputInteractionHostOptions["onMouseAsync"]>;
  readonly onPointerContinuation: NonNullable<InputInteractionHostOptions["onPointerContinuation"]>;
}

export function createPublicSelectionPointerBridge(
  controller: TextSelectionController,
  onMouse: InputInteractionHostOptions["onMouse"],
  onMouseAsync: InputInteractionHostOptions["onMouseAsync"],
  onSelectionChange: () => void,
): PublicSelectionPointerBridge {
  const decisions = new WeakSet<object>();
  const dispatchSelection = (event: InputMouseEvent): boolean => {
    const selected = controller.dispatchPointer(event);
    decisions.add(event);
    if (selected.changed) onSelectionChange();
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
