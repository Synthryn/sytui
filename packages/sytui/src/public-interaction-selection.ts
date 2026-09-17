import type { InputInteractionHostOptions, InputMouseEvent } from "@sytui/host-node";
import type { TextSelectionController } from "@sytui/controllers";
import type { SytuiInteraction } from "./facade-types.ts";

type InteractionSurface = SytuiInteraction;
type InteractionEvent = Parameters<InteractionSurface["dispatch"]>[0];
type InteractionResult = ReturnType<InteractionSurface["dispatch"]>;

export interface PublicSelectionPointerBridge {
  readonly decisions: WeakSet<object>;
  readonly onMouse: NonNullable<InputInteractionHostOptions["onMouse"]>;
  readonly onMouseAsync: NonNullable<InputInteractionHostOptions["onMouseAsync"]>;
  readonly wrap: (surface: InteractionSurface) => InteractionSurface;
}

export function createPublicSelectionPointerBridge(
  controller: TextSelectionController,
  onMouse: InputInteractionHostOptions["onMouse"],
  onMouseAsync: InputInteractionHostOptions["onMouseAsync"],
  onSelectionChange: () => void,
): PublicSelectionPointerBridge {
  const decisions = new WeakSet<object>();
  const dispatchSelection = (event: InputMouseEvent): boolean => {
    decisions.add(event);
    const selected = controller.dispatchPointer(event);
    if (selected.changed) onSelectionChange();
    return selected.handled;
  };
  const dispatchMouse = (event: InputMouseEvent): boolean => {
    const customHandled = onMouse?.(event);
    if (customHandled === true) {
      decisions.add(event);
      return true;
    }
    return dispatchSelection(event);
  };
  const dispatchMouseAsync =
    onMouseAsync === undefined
      ? dispatchMouse
      : async (event: InputMouseEvent): Promise<boolean> => {
          decisions.add(event);
          const customHandled = await onMouseAsync(event);
          if (customHandled === true) return true;
          return dispatchSelection(event);
        };
  return Object.freeze({
    decisions,
    onMouse: dispatchMouse,
    onMouseAsync: dispatchMouseAsync,
    wrap: (surface: InteractionSurface) =>
      wrapSelectionSurface(surface, decisions, dispatchSelection),
  });
}

function wrapSelectionSurface(
  surface: InteractionSurface,
  decisions: WeakSet<object>,
  dispatchSelection: (event: InputMouseEvent) => boolean,
): InteractionSurface {
  const complete = (event: InteractionEvent, result: InteractionResult): InteractionResult => {
    if (
      !result.ok ||
      event.type !== "mouse" ||
      !selectionPointerContinuation(event.action) ||
      decisions.has(event)
    ) {
      return result;
    }
    const selected = dispatchSelection(event);
    if (!selected) return result;
    return Object.freeze({
      ...result,
      value: Object.freeze({ ...result.value, handled: true }),
    });
  };
  return Object.freeze({
    get artifacts(): InteractionSurface["artifacts"] {
      return surface.artifacts;
    },
    get snapshot(): InteractionSurface["snapshot"] {
      return surface.snapshot;
    },
    dispatch: (event: InteractionEvent): InteractionResult =>
      complete(event, surface.dispatch(event)),
    dispatchAsync: (event: InteractionEvent): Promise<InteractionResult> =>
      surface.dispatchAsync(event).then((result) => complete(event, result)),
    dispatchBatchAsync: (
      events: readonly InteractionEvent[],
    ): Promise<readonly InteractionResult[]> =>
      surface.dispatchBatchAsync(events).then((results) =>
        Object.freeze(
          results.map((result, index) => {
            const event = events[index];
            return event === undefined ? result : complete(event, result);
          }),
        ),
      ),
  });
}

function selectionPointerContinuation(
  action: InputMouseEvent["action"],
): action is "cancel" | "move" | "release" {
  return action === "cancel" || action === "move" || action === "release";
}
