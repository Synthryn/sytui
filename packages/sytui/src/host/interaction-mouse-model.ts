import { HoverOwnerTracker } from "../core/render-state.ts";
import {
  type CommandInvocation,
  type InteractionError,
  type InteractionResult,
  type PointerButton,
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
import type { InputMouseEvent } from "./input-types.ts";
import type { InputInteractionLifecycle } from "./interaction-handlers.ts";
import type { ActivePointerState, dispatchPointerLifecycle } from "./interaction-pointer-state.ts";

export const LEGACY_POINTER_ID = 0;

export type InputMouseHandlerResult = boolean | void;
type InputMouseHandler = (event: InputMouseEvent) => InputMouseHandlerResult;
export type InputAsyncMouseHandler = (
  event: InputMouseEvent,
  context?: { readonly signal: AbortSignal },
) => InputMouseHandlerResult | Promise<InputMouseHandlerResult>;
type InputCommandHandler = (invocation: CommandInvocation) => undefined;
type InputAsyncCommandHandler = (
  invocation: CommandInvocation,
  context?: { readonly signal: AbortSignal },
) => void | Promise<void>;

export interface MouseDispatchOptions<Receipt> {
  readonly activePointer: ActivePointerState | null;
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly pointerTargetAllowed: (targetId: bigint, ownerId: bigint) => boolean;
  readonly beforeFocus?: () => InteractionResult<boolean>;
  readonly beforeFocusAsync?: () => Promise<InteractionResult<boolean>>;
  readonly onCommand: InputCommandHandler | undefined;
  readonly onCommandAsync: InputAsyncCommandHandler | undefined;
  readonly onMouse: InputMouseHandler | undefined;
  readonly onMouseAsync: InputAsyncMouseHandler | undefined;
  readonly lifecycle: InputInteractionLifecycle | undefined;
  readonly isCurrent?: () => boolean;
  readonly authorizeCallbacks?: (() => InteractionResult<boolean>) | undefined;
  readonly pointer: PointerRouter;
  readonly receipt: (
    event: InputMouseEvent,
    handled: boolean,
    targetId: bigint | null,
    command: CommandInvocation | null,
    pointer: PointerOutcome | null,
  ) => InteractionResult<Receipt>;
  readonly setActivePointer: (activePointer: ActivePointerState | null) => void;
  readonly setPointerMetadata: (pointer: PointerEventMetadata | null) => void;
}

export interface PreparedMouseEvent {
  readonly activePointer: ActivePointerState | null;
  readonly button: PointerButton;
  readonly event: InputMouseEvent;
  readonly input: Parameters<typeof dispatchPointerLifecycle>[1];
  readonly outcome: PointerOutcome;
  readonly pointer: PointerEventMetadata;
}

interface PendingHoverMotion {
  readonly event: InputMouseEvent;
  readonly handler: InputAsyncMouseHandler;
  readonly lifecycle: InputInteractionLifecycle | undefined;
}

export interface HoverMotionQueue {
  failure: InteractionError | null;
  pending: PendingHoverMotion | null;
  running: boolean;
  aborted: boolean;
  currentRelease: (() => void) | undefined;
  removeAbortListener: (() => void) | undefined;
}

export const HOVER_ABORTED = Symbol("sytui-hover-aborted");

export interface HoverFallbackOperation {
  readonly value: typeof HOVER_ABORTED | InputMouseHandlerResult | Promise<InputMouseHandlerResult>;
  readonly release: () => void;
}

// Bare motion is not a pointer lifecycle transition, so its hover owner lives beside the router
// instead of arming a drag in it.
export const hoverOwners = new WeakMap<PointerRouter, HoverOwnerTracker>();
// One async fallback runs per pointer and only the newest motion waits, so a motion flood stays finite.
export const hoverMotionQueues = new WeakMap<PointerRouter, HoverMotionQueue>();

export function retireHoverMotionQueue(pointer: PointerRouter, queue: HoverMotionQueue): void {
  if (hoverMotionQueues.get(pointer) !== queue) return;
  queue.removeAbortListener?.();
  queue.removeAbortListener = undefined;
  hoverMotionQueues.delete(pointer);
}

/** Return the committed hover owner associated with one host pointer router. */
export function hoverOwnerFor(pointer: PointerRouter): bigint | null {
  return hoverOwners.get(pointer)?.ownerId ?? null;
}

export function commitHoverOwner(
  pointer: PointerRouter,
  ownerId: bigint | null,
): ReturnType<HoverOwnerTracker["commit"]> {
  const existing = hoverOwners.get(pointer);
  if (existing !== undefined) return existing.commit(ownerId);
  const tracker = new HoverOwnerTracker();
  hoverOwners.set(pointer, tracker);
  return tracker.commit(ownerId);
}
