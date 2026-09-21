import { normalizeFrame, type TextSelectionFrame } from "./text-selection-frame.ts";
import { type TextInputWordPolicy } from "./text-input-navigation.ts";
import type { ControllerError } from "./shared.ts";
import {
  normalizeGranularity,
  normalizeSelection,
  normalizeWordPolicy,
} from "./text-selection-validation.ts";
import type {
  TextSelectionRange,
  TextSelectionSnapshot,
  TextSelectionGranularity,
  TextSelectionControllerOptions,
  TextSelectionPoint,
} from "./text-selection-snapshot.ts";

export const DEFAULT_TEXT_SELECTION_GRANULARITY: TextSelectionGranularity = "cell";
export const DEFAULT_TEXT_SELECTION_WORD_POLICY: TextInputWordPolicy = "unicode";

export interface TextSelectionRuntime {
  readonly wordPolicy: TextInputWordPolicy;
  onChange: ((snapshot: TextSelectionSnapshot) => void) | undefined;
  readonly listeners: Set<(snapshot: TextSelectionSnapshot) => void>;
  readonly listenerSubscriptions: Map<(snapshot: TextSelectionSnapshot) => void, number>;
  frame: TextSelectionFrame | null;
  selection: TextSelectionRange | null;
  granularity: TextSelectionGranularity;
  dragAnchor: TextSelectionPoint | null;
  dragRange: TextSelectionRange | null;
  dragging: boolean;
  lastClick: TextSelectionPoint | null;
  lastClickCount: number;
  active: boolean;
  focused: boolean;
  revision: bigint;
  listenerFailure: ControllerError | null;
  disposed: boolean;
  subscriptionCount: number;
}

export function createTextSelectionRuntime(
  options: TextSelectionControllerOptions = {},
): TextSelectionRuntime {
  const wordPolicy = normalizeWordPolicy(options.wordPolicy ?? DEFAULT_TEXT_SELECTION_WORD_POLICY);
  const granularity = normalizeGranularity(
    options.granularity ?? DEFAULT_TEXT_SELECTION_GRANULARITY,
  );
  const frame = normalizeFrame(options.frame ?? null);
  const selection = normalizeSelection(options.selection ?? null, frame);
  const active = options.active === true || options.focused === true;
  const focused = options.focused === true;
  if (options.onChange !== undefined && typeof options.onChange !== "function") {
    throw new TypeError("text selection onChange must be a function");
  }
  return {
    wordPolicy,
    onChange: options.onChange,
    listeners: new Set(),
    listenerSubscriptions: new Map(),
    frame,
    selection,
    granularity,
    dragAnchor: null,
    dragRange: null,
    dragging: false,
    lastClick: null,
    lastClickCount: 0,
    active,
    focused,
    revision: 0n,
    listenerFailure: null,
    disposed: false,
    subscriptionCount: 0,
  };
}
