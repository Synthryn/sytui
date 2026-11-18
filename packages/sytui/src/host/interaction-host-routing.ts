import {
  type CommandInvocation,
  type InteractionResult,
  type PointerEventMetadata,
} from "../core/interaction-shared.ts";
import { type CommandRegistry } from "../core/interaction-commands.ts";
import { type EventDispatcher } from "../core/interaction-events.ts";
import { type FocusManager } from "../core/interaction-focus.ts";
import {
  type HitTester,
  type PointerOutcome,
  type PointerRouter,
} from "../core/interaction-pointer.ts";
import type { InputFocusEvent, InputKeyEvent, InputMouseEvent } from "./index.ts";
import type {
  InputInteractionAsyncCommandHandler,
  InputInteractionAsyncMouseHandler,
  InputInteractionCommandHandler,
  InputInteractionMouseHandler,
  InputInteractionReceipt,
} from "./interaction-host.ts";
import type { InputInteractionLifecycle } from "./interaction-handlers.ts";
import {
  dispatchInteractionFocusAsync,
  dispatchInteractionKey,
  dispatchInteractionKeyAsync,
  cancelInteractionComposition,
  cancelInteractionCompositionAsync,
  type LifecycleContext,
} from "./interaction-lifecycle.ts";
import {
  dispatchMouseEventAsync,
  hoverOwnerFor,
  type MouseDispatchOptions,
} from "./interaction-mouse.ts";
import type { InputInteractionHostOperations } from "./interaction-host-operations.ts";
import type { ActivePointerState } from "./interaction-pointer-state.ts";
import { continuePointerDispatch } from "./interaction-pointer-continuation.ts";

export interface InteractionHostRoutingOptions {
  readonly activePointer: () => ActivePointerState | null;
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly lifecycle: InputInteractionLifecycle;
  readonly lifecycleContext: (dispatchGeneration?: number) => LifecycleContext;
  readonly onCommand: InputInteractionCommandHandler | undefined;
  readonly onCommandAsync: InputInteractionAsyncCommandHandler | undefined;
  readonly onMouse: InputInteractionMouseHandler | undefined;
  readonly onMouseAsync: InputInteractionAsyncMouseHandler | undefined;
  readonly onPointerContinuation: InputInteractionMouseHandler | undefined;
  readonly operations: InputInteractionHostOperations;
  readonly pointer: PointerRouter;
  readonly pointerTargetAllowed: (targetId: bigint, ownerId: bigint) => boolean;
  readonly receipt: (
    event: InputMouseEvent,
    handled: boolean,
    targetId: bigint | null,
    command: CommandInvocation | null,
    pointer: PointerOutcome | null,
  ) => InteractionResult<InputInteractionReceipt>;
  readonly setActivePointer: (activePointer: ActivePointerState | null) => void;
  readonly setPointerMetadata: (pointer: PointerEventMetadata | null) => void;
  readonly isCurrent: (dispatchGeneration: number) => boolean;
}

export function dispatchHostKey(
  options: Pick<InteractionHostRoutingOptions, "lifecycleContext">,
  event: InputKeyEvent,
): InteractionResult<InputInteractionReceipt> {
  return dispatchInteractionKey(options.lifecycleContext(), event);
}

export function dispatchHostKeyAsync(
  options: Pick<InteractionHostRoutingOptions, "lifecycleContext">,
  event: InputKeyEvent,
  dispatchGeneration: number,
): Promise<InteractionResult<InputInteractionReceipt>> {
  return dispatchInteractionKeyAsync(options.lifecycleContext(dispatchGeneration), event);
}

export function dispatchHostFocusAsync(
  options: Pick<InteractionHostRoutingOptions, "lifecycleContext">,
  event: InputFocusEvent,
  dispatchGeneration: number,
): Promise<InteractionResult<InputInteractionReceipt>> {
  return dispatchInteractionFocusAsync(options.lifecycleContext(dispatchGeneration), event);
}

export function dispatchHostMouse(
  options: InteractionHostRoutingOptions,
  event: InputMouseEvent,
  wheelDelta: number = event.delta,
  wheelDeltaColumn: number = event.deltaColumn ?? 0,
  previousFocus: bigint | null = options.focus.state.focusedNodeId,
  previousHover: bigint | null = hoverOwnerFor(options.pointer),
): InteractionResult<InputInteractionReceipt> {
  const result = options.operations.dispatchMouse(
    event,
    wheelDelta,
    wheelDeltaColumn,
    previousFocus,
    previousHover,
  );
  return continuePointerDispatch(event, result, options.onPointerContinuation);
}

export async function dispatchHostMouseAsync(
  options: InteractionHostRoutingOptions,
  event: InputMouseEvent,
  dispatchGeneration: number,
  wheelDelta: number = event.delta,
  wheelDeltaColumn: number = event.deltaColumn ?? 0,
  previousFocus: bigint | null = options.focus.state.focusedNodeId,
  previousHover: bigint | null = hoverOwnerFor(options.pointer),
): Promise<InteractionResult<InputInteractionReceipt>> {
  const result = await options.operations.dispatchMouseAsync(
    event,
    dispatchGeneration,
    wheelDelta,
    wheelDeltaColumn,
    previousFocus,
    previousHover,
  );
  return continuePointerDispatch(event, result, options.onPointerContinuation);
}

export function createHostMouseDispatchOptions(
  options: InteractionHostRoutingOptions,
  dispatchGeneration: number,
): MouseDispatchOptions<InputInteractionReceipt> {
  return {
    activePointer: options.activePointer(),
    commands: options.commands,
    dispatcher: options.dispatcher,
    focus: options.focus,
    hitTester: options.hitTester,
    onCommand: options.onCommand,
    onCommandAsync: options.onCommandAsync,
    onMouse: options.onMouse,
    onMouseAsync: options.onMouseAsync,
    lifecycle: options.lifecycle,
    isCurrent: () => options.isCurrent(dispatchGeneration),
    authorizeCallbacks: options.lifecycleContext(dispatchGeneration).authorizeCallbacks,
    pointer: options.pointer,
    pointerTargetAllowed: options.pointerTargetAllowed,
    beforeFocus: () => cancelInteractionComposition(options.lifecycleContext()),
    beforeFocusAsync: () =>
      cancelInteractionCompositionAsync(options.lifecycleContext(dispatchGeneration)),
    receipt: options.receipt,
    setActivePointer: options.setActivePointer,
    setPointerMetadata: options.setPointerMetadata,
  };
}

export function dispatchHostMouseEventAsync(
  options: InteractionHostRoutingOptions,
  event: InputMouseEvent,
  dispatchGeneration: number,
  wheelDelta: number,
  wheelDeltaColumn: number,
): Promise<InteractionResult<InputInteractionReceipt>> {
  return dispatchMouseEventAsync(
    createHostMouseDispatchOptions(options, dispatchGeneration),
    event,
    wheelDelta,
    wheelDeltaColumn,
  );
}
