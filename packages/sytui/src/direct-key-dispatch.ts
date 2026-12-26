import type { InputInteractionHost, InputInteractionReceipt, InputKeyEvent } from "./host/index.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";

type Dispatched = ReturnType<InputInteractionHost["dispatch"]>;

/**
 * The receipt for a dispatched stroke a raw key handler consumed. Dispatched keys must reach
 * `onKeyDown` before routing, or Escape moves focus while the dialog its handler closes stays open.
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
