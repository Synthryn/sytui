import {
  MAX_INTERACTION_DEPTH,
  type CommandContext,
  type CommandInvocation,
  type CommandRegistry,
  type EventDispatcher,
  type FocusManager,
  type InteractionError,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerButton,
  type PointerEventMetadata,
  type PointerGesture,
  type PointerOutcome,
} from "@sytui/core";
import type { InputParserEvent } from "./input-parser-types.ts";
import type {
  InputInteractionReceipt,
  InputInteractionRoute,
  InputInteractionViewport,
} from "./interaction-host.ts";
import { isPointerTargetAllowed } from "./interaction-pointer-authorization.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";

interface InteractionReceiptState {
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

type InteractionReceiptArguments = [
  event: InputParserEvent,
  route: InputInteractionRoute,
  handled: boolean,
  targetId: bigint | null,
  command: CommandInvocation | null,
  keyboard: KeyboardOutcome | null,
  pointer?: PointerOutcome | null,
];

export function createInteractionReceipt(
  readState: () => InteractionReceiptState,
): (...args: InteractionReceiptArguments) => InteractionResult<InputInteractionReceipt> {
  return (event, route, handled, targetId, command, keyboard, pointer = null) => {
    const state = readState();
    return success(
      Object.freeze({
        command,
        event,
        handled,
        keyboard,
        pointer,
        route,
        targetId,
        terminalFocused: state.terminalFocused,
        viewport: state.viewport,
      }),
    );
  };
}

export function createCommandContext(
  focus: FocusManager,
  inputRoute: "keyboard" | "pointer",
): CommandContext {
  const state = focus.state;
  return {
    focusedNodeId: state.focusedNodeId,
    modalScopeId: state.modalScopeIds.at(-1) ?? null,
    selectedNodeIds: state.selectedNodeIds,
    inputRoute,
  };
}

export function dispatchPointerCommand(
  commands: CommandRegistry,
  dispatcher: EventDispatcher,
  focus: FocusManager,
  gesture: PointerGesture,
  button: PointerButton,
  targetId: bigint | null,
  ownerId: bigint | null,
  pointer: PointerEventMetadata,
  isTargetAllowed: (targetId: bigint, ownerId: bigint) => boolean = (target, owner) =>
    isPointerTargetAllowed(focus, dispatcher, target, owner),
): InteractionResult<CommandInvocation | null> {
  const context = createCommandContext(focus, "pointer");
  const candidates = pointerCommandTargetIds(dispatcher, targetId, ownerId, isTargetAllowed);
  if (!candidates.ok) return candidates;
  for (const candidateId of candidates.value) {
    const command = commands.dispatch(
      { kind: "pointer", gesture, button, targetId: candidateId, pointer },
      context,
    );
    if (command.ok) return command;
    if (command.error.code !== "interaction-command-missing") return command;
  }
  return success(null);
}

export function hasPointerCommandRoute(
  commands: CommandRegistry,
  dispatcher: EventDispatcher,
  focus: FocusManager,
  gesture: PointerGesture,
  button: PointerButton,
  targetId: bigint | null,
  ownerId: bigint | null,
  context: CommandContext,
  isTargetAllowed: (targetId: bigint, ownerId: bigint) => boolean = (target, owner) =>
    isPointerTargetAllowed(focus, dispatcher, target, owner),
): boolean {
  const candidates = pointerCommandTargetIds(dispatcher, targetId, ownerId, isTargetAllowed);
  if (!candidates.ok) return false;
  for (const candidateId of candidates.value) {
    if (commands.hasPointerRoute(gesture, button, candidateId, context)) return true;
  }
  return false;
}

function pointerCommandTargetIds(
  dispatcher: EventDispatcher,
  targetId: bigint | null,
  ownerId: bigint | null,
  isTargetAllowed: (targetId: bigint, ownerId: bigint) => boolean,
): InteractionResult<readonly bigint[]> {
  const ids: bigint[] = [];
  const seen = new Set<string>();
  const appendAncestors = (start: bigint | null): InteractionResult<boolean> => {
    const path = new Set<string>();
    let depth = 0;
    let current = start;
    while (current !== null) {
      const key = current.toString(10);
      if (path.has(key) || depth >= MAX_INTERACTION_DEPTH) {
        return failure(pointerCommandPathError(key));
      }
      path.add(key);
      const target = dispatcher.getTarget(current);
      if (target === undefined) {
        return success(true);
      }
      if (
        pointerTargetEnabled(target) &&
        isTargetAllowed(targetId ?? current, current) &&
        !seen.has(key)
      ) {
        seen.add(key);
        ids.push(current);
      }
      current = target.parentId;
      depth += 1;
    }
    return success(true);
  };
  const targetPath = appendAncestors(targetId);
  if (!targetPath.ok) return targetPath;
  const ownerPath = appendAncestors(ownerId);
  if (!ownerPath.ok) return ownerPath;
  return success(Object.freeze(ids));
}

function pointerCommandPathError(nodeKey: string): InteractionError {
  return Object.freeze({
    code: "interaction-limit-exceeded" as const,
    operation: "interaction.pointer.command",
    expected: Object.freeze([`an acyclic target path of at most ${MAX_INTERACTION_DEPTH} nodes`]),
    received: Object.freeze([nodeKey]),
    remedy: "repair the semantic parent chain before dispatching this pointer command",
    severity: "error" as const,
    redacted: true as const,
  });
}

export function dispatchInteractionBatch<Value>(
  events: readonly InputParserEvent[],
  dispatch: (event: InputParserEvent) => Value,
): readonly Value[] {
  return Object.freeze(events.map((event) => dispatch(event)));
}

export async function dispatchInteractionBatchAsync<Value>(
  events: readonly InputParserEvent[],
  dispatch: (event: InputParserEvent) => Promise<Value>,
): Promise<readonly Value[]> {
  const results: Value[] = [];
  for (const event of events) results.push(await dispatch(event));
  return Object.freeze(results);
}

export function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
