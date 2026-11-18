import type {
  CommandInvocation,
  InteractionError,
  InteractionResult,
} from "../core/interaction-shared.ts";
import type { KeyboardOutcome } from "../core/interaction-keyboard.ts";
import type { PointerOutcome } from "../core/interaction-pointer.ts";
import type { InputEvent } from "./index.ts";
import type { InputInteractionReceipt, InputInteractionRoute } from "./interaction-host.ts";

export const SYNCHRONOUS_DISPATCH_BUSY_ERROR: InteractionError = Object.freeze({
  code: "interaction-event-failed",
  operation: "interaction.dispatch",
  expected: Object.freeze(["no asynchronous interaction dispatch in progress"]),
  received: Object.freeze(["an asynchronous interaction dispatch is in progress"]),
  remedy: "await pending asynchronous interaction dispatches before dispatching synchronously",
  severity: "error",
  redacted: true,
});

export const CLOSED_DISPATCH_ERROR: InteractionError = Object.freeze({
  code: "interaction-event-failed",
  operation: "interaction.dispatch",
  expected: Object.freeze(["an open interaction host"]),
  received: Object.freeze(["the interaction host is closed"]),
  remedy: "create a new interaction host before dispatching input",
  severity: "error",
  redacted: true,
});

export function ignoredInteractionReceipt(
  event: InputEvent,
  receipt: (
    event: InputEvent,
    route: InputInteractionRoute,
    handled: boolean,
    targetId: bigint | null,
    command: CommandInvocation | null,
    keyboard: KeyboardOutcome | null,
    pointer?: PointerOutcome | null,
  ) => InteractionResult<InputInteractionReceipt>,
): InteractionResult<InputInteractionReceipt> {
  return receipt(event, "ignored", false, null, null, null);
}

export function isCurrentInteractionDispatch(
  dispatchGeneration: number,
  currentGeneration: number,
  dispatchAborted: boolean,
  lifecycleAborted: boolean,
): boolean {
  return dispatchGeneration === currentGeneration && !dispatchAborted && !lifecycleAborted;
}
