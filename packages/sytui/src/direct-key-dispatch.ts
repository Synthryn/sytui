import type {
  InputInteractionHost,
  InputInteractionReceipt,
  InputKeyEvent,
} from "@sytui/host-node";
import type { DirectInputHooks } from "./direct-events.ts";

type Dispatched = ReturnType<InputInteractionHost["dispatch"]>;

/**
 * A key stroke given to `interaction.dispatch` or `dispatchAsync` meets the application the way
 * terminal input does: raw key handlers (`onKeyDown`) run before routing and press callbacks after
 * it. Without that the host moves focus for Escape while the dialog that handler closes stays rendered.
 * This is the receipt for a stroke a handler consumed: nothing was routed.
 */
export function consumedKeyResult(host: InputInteractionHost, event: InputKeyEvent): Dispatched {
  const { focusedNodeId, terminalFocused, viewport } = host.snapshot;
  const value: InputInteractionReceipt = Object.freeze({
    command: null,
    event,
    handled: true,
    keyboard: null,
    pointer: null,
    route: "ignored",
    targetId: focusedNodeId,
    terminalFocused,
    viewport,
  });
  return Object.freeze({ ok: true, value });
}

/** Runs the press callbacks the routed `result` decided, and returns it. */
export function afterKey(
  hooks: DirectInputHooks,
  event: InputKeyEvent,
  result: Dispatched,
): Dispatched {
  hooks.postRouteKey(event, result.ok ? result.value : null);
  return result;
}
