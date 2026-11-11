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

const DEFAULT_TEXT_SELECTION_GRANULARITY: TextSelectionGranularity = "cell";
const DEFAULT_TEXT_SELECTION_WORD_POLICY: TextInputWordPolicy = "unicode";

/** The frame a selection reads, normalized the first time it is read. */
export interface TextSelectionFrameSlot {
  read(): TextSelectionFrame | null;
}

export function readySelectionFrame(frame: TextSelectionFrame | null): TextSelectionFrameSlot {
  return { read: () => frame };
}

/** Defers `source()` and its validation until a consumer reads the frame; a commit nobody reads pays nothing. */
export function lazySelectionFrame(
  source: () => TextSelectionFrame | null,
): TextSelectionFrameSlot {
  let resolved = false;
  let value: TextSelectionFrame | null = null;
  return {
    read() {
      if (!resolved) {
        value = normalizeFrame(source());
        resolved = true;
      }
      return value;
    },
  };
}

export interface TextSelectionRuntime {
  readonly wordPolicy: TextInputWordPolicy;
  onChange: ((snapshot: TextSelectionSnapshot) => void) | undefined;
  readonly listeners: Set<(snapshot: TextSelectionSnapshot) => void>;
  readonly listenerSubscriptions: Map<(snapshot: TextSelectionSnapshot) => void, number>;
  frameSlot: TextSelectionFrameSlot;
  /** The current frame, materializing a lazily supplied one. */
  readonly frame: TextSelectionFrame | null;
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
    frameSlot: readySelectionFrame(frame),
    get frame() {
      return this.frameSlot.read();
    },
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
