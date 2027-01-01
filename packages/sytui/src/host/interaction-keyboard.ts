import { admitInteractionInput } from "../core/interaction-admission-private.ts";
import { type FocusManager } from "../core/interaction-focus.ts";
import { type CommandContext, type InteractionResult } from "../core/interaction-shared.ts";
import { type KeyboardRouter, type KeyboardOutcome } from "../core/interaction-keyboard.ts";
import { type PointerOutcome } from "../core/interaction-pointer.ts";
import type { InputInteractionReceipt, InputInteractionRoute } from "./interaction-host.ts";
import type { InputEvent } from "./input-types.ts";
import type { InputKeyEvent, InputTextEvent } from "./index.ts";
import { success } from "../runtime/result.ts";
import { createCommandContext } from "./interaction-dispatch-support.ts";
import {
  dispatchKeyboardWithBaseLayout,
  isHyperKey,
  isSinglePrintable,
  keyboardInput,
  printableKeyEvent,
} from "./interaction-event-normalization.ts";
import {
  invokeInputAsync,
  invokeInputSync,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";

type TextHandler = (event: InputTextEvent) => boolean | void;
type AsyncTextHandler = (
  event: InputTextEvent,
  context?: { readonly signal: AbortSignal },
) => boolean | void | Promise<boolean | void>;
type InteractionReceipt<Value> = (
  event: InputEvent,
  route: InputInteractionRoute,
  handled: boolean,
  targetId: bigint | null,
  command: null,
  keyboard: KeyboardOutcome | null,
  pointer?: PointerOutcome | null,
) => InteractionResult<Value>;

export function dispatchKeyboardEvent(
  keyboard: KeyboardRouter,
  focus: FocusManager,
  event: InputKeyEvent,
  authorize?: () => InteractionResult<boolean>,
  commandContext: (published: CommandContext) => CommandContext = (published) => published,
): InteractionResult<KeyboardOutcome> {
  if (isHyperKey(event))
    return success({
      targetId: focus.state.focusedNodeId,
      command: null,
      event: null,
      handled: false,
      unhandledReason: "unmatched-route",
    });
  return dispatchKeyboardWithBaseLayout(
    event,
    (key) =>
      keyboard.dispatch(
        admitInteractionInput(keyboardInput(key, event.modifiers), authorize),
        commandContext(createCommandContext(focus, "keyboard")),
      ),
    (value) => value.command !== null,
  );
}

export function isKeyRelease(event: InputKeyEvent): boolean {
  return event.eventType === "release";
}

export function dispatchKeyText(
  event: InputKeyEvent,
  focusedTextInput: boolean,
  onText: TextHandler | undefined,
  asyncHandlerConfigured: boolean,
): InteractionResult<boolean> | null {
  if (!focusedTextInput || event.text === undefined) return null;
  return invokeInputSync("text", onText, associatedTextEvent(event), asyncHandlerConfigured);
}

export async function dispatchKeyTextAsync(
  event: InputKeyEvent,
  focusedTextInput: boolean,
  onText: AsyncTextHandler | undefined,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<boolean> | null> {
  if (!focusedTextInput || event.text === undefined) return null;
  return invokeInputAsync("text", onText, associatedTextEvent(event), lifecycle);
}

export function dispatchTextEvent(
  event: InputTextEvent,
  focusedTextInput: boolean,
  dispatchKey: (event: InputKeyEvent) => InteractionResult<InputInteractionReceipt>,
  onText: TextHandler | undefined,
  asyncHandlerConfigured: boolean,
  focusedNodeId: bigint | null,
  receipt: InteractionReceipt<InputInteractionReceipt>,
  shouldReplayPrintableKeys: (text: string) => boolean = () => false,
  isCurrent: () => boolean = () => true,
): InteractionResult<InputInteractionReceipt> {
  if (!focusedTextInput && event.composition === undefined) {
    const characters = printableCharacters(event.text);
    if (characters !== null && (characters.length === 1 || shouldReplayPrintableKeys(event.text))) {
      // Classic terminals coalesce adjacent printable bytes; replay them as
      // strokes only when a composite route can consume the burst.
      let unhandled = "";
      let handledKeyboard: InteractionResult<InputInteractionReceipt> | undefined;
      for (const character of characters) {
        if (!isCurrent()) return receipt(event, "ignored", false, null, null, null);
        const keyboard = dispatchKey(printableKeyEvent({ ...event, text: character }));
        if (!isCurrent()) return receipt(event, "ignored", false, null, null, null);
        if (!keyboard.ok) return keyboard;
        if (keyboard.value.handled) handledKeyboard = keyboard;
        else unhandled += character;
      }
      if (unhandled.length === 0 && handledKeyboard !== undefined) return handledKeyboard;
      if (unhandled.length > 0) {
        const handled = invokeInputSync(
          "text",
          onText,
          { ...event, text: unhandled },
          asyncHandlerConfigured,
        );
        if (!handled.ok) return handled;
        if (!isCurrent()) return receipt(event, "ignored", false, null, null, null);
        return receipt(event, "text", handled.value, focusedNodeId, null, null);
      }
    }
  }
  const handled = invokeInputSync("text", onText, event, asyncHandlerConfigured);
  if (!handled.ok) return handled;
  return receipt(event, "text", handled.value, focusedNodeId, null, null);
}

export async function dispatchTextEventAsync(
  event: InputTextEvent,
  focusedTextInput: boolean,
  dispatchKey: (event: InputKeyEvent) => Promise<InteractionResult<InputInteractionReceipt>>,
  onText: AsyncTextHandler | undefined,
  focusedNodeId: bigint | null,
  receipt: InteractionReceipt<InputInteractionReceipt>,
  lifecycle?: InputInteractionLifecycle,
  shouldReplayPrintableKeys: (text: string) => boolean = () => false,
  isCurrent: () => boolean = () => true,
): Promise<InteractionResult<InputInteractionReceipt>> {
  if (!focusedTextInput && event.composition === undefined) {
    const characters = printableCharacters(event.text);
    if (characters !== null && (characters.length === 1 || shouldReplayPrintableKeys(event.text))) {
      let unhandled = "";
      let handledKeyboard: InteractionResult<InputInteractionReceipt> | undefined;
      for (const character of characters) {
        if (!isCurrent()) return receipt(event, "ignored", false, null, null, null);
        const keyboard = await dispatchKey(printableKeyEvent({ ...event, text: character }));
        if (!isCurrent()) return receipt(event, "ignored", false, null, null, null);
        if (!keyboard.ok) return keyboard;
        if (keyboard.value.handled) handledKeyboard = keyboard;
        else unhandled += character;
      }
      if (unhandled.length === 0 && handledKeyboard !== undefined) return handledKeyboard;
      if (unhandled.length > 0) {
        const handled = await invokeInputAsync(
          "text",
          onText,
          { ...event, text: unhandled },
          lifecycle,
        );
        if (!handled.ok) return handled;
        if (!isCurrent()) return receipt(event, "ignored", false, null, null, null);
        return receipt(event, "text", handled.value, focusedNodeId, null, null);
      }
    }
  }
  const handled = await invokeInputAsync("text", onText, event, lifecycle);
  if (!handled.ok) return handled;
  return receipt(event, "text", handled.value, focusedNodeId, null, null);
}

function printableCharacters(text: string): readonly string[] | null {
  const characters = Array.from(text);
  return characters.length > 0 && characters.every(isSinglePrintable) ? characters : null;
}

function associatedTextEvent(event: InputKeyEvent): InputTextEvent {
  return Object.freeze({
    type: "text",
    text: event.text ?? "",
    routeGeneration: event.routeGeneration,
    sourceKeyEvent: event,
  });
}
