import type { InteractionResult } from "../core/interaction-shared.ts";
import type {
  InputInteractionAsyncPasteHandler,
  InputInteractionPasteHandler,
  InputInteractionReceipt,
} from "./interaction-host.ts";
import type { InputPasteEvent } from "./input-types.ts";
import {
  invokeInputAsync,
  invokeInputSync,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";

type PasteReceipt = (
  event: InputPasteEvent,
  route: "paste",
  handled: boolean,
  targetId: bigint | null,
  command: null,
  keyboard: null,
) => InteractionResult<InputInteractionReceipt>;

export function dispatchHostPaste(
  event: InputPasteEvent,
  onPaste: InputInteractionPasteHandler | undefined,
  asyncConfigured: boolean,
  focusedNodeId: bigint | null,
  receipt: PasteReceipt,
): InteractionResult<InputInteractionReceipt> {
  const handled = invokeInputSync("paste", onPaste, event, asyncConfigured);
  if (!handled.ok) return handled;
  return receipt(event, "paste", handled.value, focusedNodeId, null, null);
}

export async function dispatchHostPasteAsync(
  event: InputPasteEvent,
  onPaste: InputInteractionAsyncPasteHandler | undefined,
  lifecycle: InputInteractionLifecycle,
  focusedNodeId: bigint | null,
  receipt: PasteReceipt,
): Promise<InteractionResult<InputInteractionReceipt>> {
  const handled = await invokeInputAsync("paste", onPaste, event, lifecycle);
  if (!handled.ok) return handled;
  return receipt(event, "paste", handled.value, focusedNodeId, null, null);
}
