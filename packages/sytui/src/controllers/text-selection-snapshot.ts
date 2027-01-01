import {
  ControllerInputError,
  describeCause,
  errorRecord,
  MAX_CONTROLLER_LISTENERS,
  type ControllerResult,
} from "./shared.ts";
import { extractSelection } from "./text-selection-extract.ts";
import { withinBox } from "./text-selection-geometry.ts";
import { isScrolled, scrolledText } from "./text-selection-scrolled-text.ts";
import type { TextSelectionFrame } from "./text-selection-frame.ts";
import type { TextInputWordPolicy } from "./text-input-navigation.ts";
import type { TextSelectionRuntime } from "./text-selection-state.ts";
import { success } from "../runtime/result.ts";

export type TextSelectionGranularity = "cell" | "word" | "line";

export interface TextSelectionPoint {
  readonly column: number;
  readonly row: number;
  /**
   * Where a selected word starts and ends in the text of this cell. Narrow proportional letters
   * share a cell, and the neighbours of a word's first or last letter are not part of the word.
   */
  readonly textStart?: number;
  readonly textEnd?: number;
}

export interface TextSelectionRange {
  readonly anchor: TextSelectionPoint;
  readonly extent: TextSelectionPoint;
  /** The first and last column taken in each row, when the selection stays in one box. */
  readonly left?: number;
  readonly right?: number;
}

export interface TextSelectionSnapshot {
  readonly revision: bigint;
  readonly frame: TextSelectionFrame | null;
  readonly selection: TextSelectionRange | null;
  readonly anchor: TextSelectionPoint | null;
  readonly extent: TextSelectionPoint | null;
  readonly granularity: TextSelectionGranularity;
  readonly selectedText: string;
  readonly hasSelection: boolean;
  readonly dragging: boolean;
  /** Whether the last gesture was a single press and release in place, which selects nothing to copy. */
  readonly clicked: boolean;
  readonly active: boolean;
  readonly focused: boolean;
}

export interface TextSelectionControllerOptions {
  readonly frame?: TextSelectionFrame | null;
  readonly selection?: TextSelectionRange | null;
  readonly granularity?: TextSelectionGranularity;
  readonly wordPolicy?: TextInputWordPolicy;
  /** Keyboard/pointer fallback is inert until explicitly activated. */
  readonly active?: boolean;
  readonly focused?: boolean;
  readonly onChange?: (snapshot: TextSelectionSnapshot) => void;
}

/** A box on the screen, in cells. */
export interface TextSelectionBox {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface TextSelectionPointerInput {
  readonly action?: "cancel" | "move" | "press" | "release" | "wheel";
  readonly button?: "none" | "primary" | "middle" | "secondary";
  readonly column: number;
  /** The column of the text shown at `column`, where the terminal shows it turned. */
  readonly textColumn?: number;
  readonly row: number;
  readonly clickCount?: number;
  readonly modifiers?: readonly string[];
  /** When the report arrived; multi-clicks count by it, not by when the app got to it. */
  readonly arrivedAtMs?: number;
  /**
   * On a press: the boxes around the pointer whose text can be selected, innermost first. With
   * them a press on no text starts at the nearest text; without them it changes nothing.
   */
  readonly within?: readonly TextSelectionBox[];
}

export interface TextSelectionKeyboardInput {
  readonly key: string;
  readonly modifiers?: readonly string[];
  readonly eventType?: "press" | "repeat" | "release";
}

export interface TextSelectionDispatch {
  readonly handled: boolean;
  readonly changed: boolean;
  readonly snapshot: TextSelectionSnapshot;
}

const always = (text: string) => (): string => text;

function readOnce(read: () => string): () => string {
  let text: string | undefined;
  return () => (text ??= read());
}

export function createTextSelectionSnapshot(state: TextSelectionRuntime): TextSelectionSnapshot {
  // The slot is captured, so a later frame never changes this snapshot, and a snapshot nobody
  // reads the frame from does not materialize it.
  const slot = state.frameSlot;
  const frame = state.selection === null ? null : slot.read();
  const selection =
    state.selection === null || frame === null
      ? state.selection
      : withinBox(frame, state.selection, state.source);
  const { scrolled } = state;
  const text =
    selection === null || frame === null
      ? () => ""
      : isScrolled(scrolled, state.selection ?? selection)
        ? // The kept rows of a long drag never change, so they are read only when someone asks.
          readOnce(() => scrolledText(scrolled))
        : always(extractSelection(frame, selection, state.source, state.ends));
  return Object.freeze({
    revision: state.revision,
    get frame() {
      return slot.read();
    },
    selection,
    anchor: selection?.anchor ?? null,
    extent: selection?.extent ?? null,
    granularity: state.granularity,
    get selectedText() {
      return text();
    },
    hasSelection: selection !== null,
    dragging: state.dragging,
    clicked: state.clicked,
    active: state.active,
    focused: state.focused,
  });
}

export function commitTextSelection(state: TextSelectionRuntime): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  state.revision += 1n;
  const snapshot = createTextSelectionSnapshot(state);
  const onChange = state.onChange;
  if (onChange !== undefined) {
    try {
      onChange(snapshot);
    } catch (cause: unknown) {
      recordListenerFailure(state, cause);
      if (state.onChange === onChange) state.onChange = undefined;
    }
  }
  for (const listener of Array.from(state.listeners)) {
    try {
      listener(snapshot);
    } catch (cause: unknown) {
      recordListenerFailure(state, cause);
      removeListener(state, listener);
    }
  }
  return snapshot;
}

export function subscribeTextSelection(
  state: TextSelectionRuntime,
  listener: (snapshot: TextSelectionSnapshot) => void,
): () => void {
  if (state.disposed) return () => undefined;
  if (typeof listener !== "function")
    throw new ControllerInputError("text selection listener must be a function");
  if (state.subscriptionCount >= MAX_CONTROLLER_LISTENERS) {
    throw new ControllerInputError(`at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`);
  }
  const subscriptions = state.listenerSubscriptions.get(listener) ?? 0;
  state.listeners.add(listener);
  state.listenerSubscriptions.set(listener, subscriptions + 1);
  state.subscriptionCount += 1;
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    removeListenerSubscription(state, listener);
  };
}

export function disposeTextSelection(state: TextSelectionRuntime): ControllerResult<null> {
  if (state.disposed) return success(null);
  state.disposed = true;
  state.onChange = undefined;
  state.listeners.clear();
  state.listenerSubscriptions.clear();
  state.subscriptionCount = 0;
  return success(null);
}

function recordListenerFailure(state: TextSelectionRuntime, cause: unknown): void {
  state.listenerFailure ??= errorRecord(
    "controller-listener-failed",
    "text-selection.notify",
    ["a non-throwing subscriber"],
    [describeCause(cause)],
    "repair or remove the subscriber before dispatching again",
  );
}

function removeListenerSubscription(
  state: TextSelectionRuntime,
  listener: (snapshot: TextSelectionSnapshot) => void,
): void {
  const subscriptions = state.listenerSubscriptions.get(listener);
  if (subscriptions === undefined) return;
  state.subscriptionCount -= 1;
  if (subscriptions === 1) {
    state.listenerSubscriptions.delete(listener);
    state.listeners.delete(listener);
  } else {
    state.listenerSubscriptions.set(listener, subscriptions - 1);
  }
}

function removeListener(
  state: TextSelectionRuntime,
  listener: (snapshot: TextSelectionSnapshot) => void,
): void {
  const subscriptions = state.listenerSubscriptions.get(listener) ?? 0;
  state.subscriptionCount -= subscriptions;
  state.listenerSubscriptions.delete(listener);
  state.listeners.delete(listener);
}
