import type { InteractionResult } from "../core/interaction-shared.ts";
import type {
  InputInteractionAsyncPasteHandler,
  InputInteractionPasteHandler,
  InputInteractionReceipt,
} from "./interaction-host.ts";
import type { InputPasteEvent } from "./input-types.ts";
import type { InputInteractionLifecycle } from "./interaction-handlers.ts";
import {
  dispatchPaste as dispatchPasteInput,
  dispatchPasteAsync as dispatchPasteInputAsync,
  pasteReceipt,
} from "./interaction-keyboard.ts";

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
  const handled = dispatchPasteInput(event, onPaste, asyncConfigured);
  if (!handled.ok) return handled;
  return pasteReceipt(event, handled.value, focusedNodeId, receipt);
}

export async function dispatchHostPasteAsync(
  event: InputPasteEvent,
  onPaste: InputInteractionAsyncPasteHandler | undefined,
  lifecycle: InputInteractionLifecycle,
  focusedNodeId: bigint | null,
  receipt: PasteReceipt,
): Promise<InteractionResult<InputInteractionReceipt>> {
  const handled = await dispatchPasteInputAsync(event, onPaste, lifecycle);
  if (!handled.ok) return handled;
  return pasteReceipt(event, handled.value, focusedNodeId, receipt);
}
