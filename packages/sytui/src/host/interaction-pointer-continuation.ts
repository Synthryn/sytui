import { ASYNC_INTERACTION_ABORTED } from "./interaction-lifecycle.ts";
import type { InteractionResult } from "../core/interaction-shared.ts";
import { failure } from "../runtime/result.ts";
import { handlerError } from "./interaction-handlers.ts";
import type { InputMouseEvent, InputEvent } from "./input-types.ts";
import type { InputInteractionMouseHandler, InputInteractionReceipt } from "./interaction-host.ts";

export function continuePointerDispatch(
  event: InputEvent,
  result: InteractionResult<InputInteractionReceipt>,
  handler: InputInteractionMouseHandler | undefined,
  authorize?: () => InteractionResult<boolean>,
): InteractionResult<InputInteractionReceipt> {
  if (handler === undefined || event.type !== "mouse" || !isPointerContinuation(event.action)) {
    return result;
  }
  const allowed = authorize?.();
  if (allowed !== undefined && !allowed.ok)
    return allowed.error === ASYNC_INTERACTION_ABORTED || !result.ok ? result : allowed;
  let handled = false;
  try {
    handled = handler(event) === true;
  } catch (cause: unknown) {
    return result.ok ? failure(handlerError("pointer-continuation", cause)) : result;
  }
  if (!result.ok || !handled) return result;
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({ ...result.value, handled: true }),
  });
}

function isPointerContinuation(
  action: InputMouseEvent["action"],
): action is "cancel" | "move" | "release" {
  return action === "cancel" || action === "move" || action === "release";
}
