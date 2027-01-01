import { normalizeFrame, type TextSelectionFrame } from "./text-selection-frame.ts";
import { type TextInputWordPolicy } from "./text-input-navigation.ts";
import type { ControllerError } from "./shared.ts";
import type { SelectionEnds } from "./text-selection-extract.ts";
import type { SelectionGap } from "./text-selection-gap.ts";
import type { TextSelectionSourceLookup } from "./text-selection-source.ts";
import { noProgress, type ScrollProgress } from "./text-selection-progress.ts";
import type { ScrolledSelection, TextSelectionScroller } from "./text-selection-scroll.ts";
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

/** Defers `source()` and its validation until the frame is read. */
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
  readonly frame: TextSelectionFrame | null;
  selection: TextSelectionRange | null;
  /** The cells `selection` was made between, where its range is not what says so. */
  ends: SelectionEnds | undefined;
  granularity: TextSelectionGranularity;
  dragAnchor: TextSelectionPoint | null;
  dragRange: TextSelectionRange | null;
  /** Set when the drag was pressed between texts: its start is beside the text, not on it. */
  dragGap: SelectionGap | null;
  dragging: boolean;
  scroller: TextSelectionScroller | undefined;
  /** The scroll area a drag was pressed in. */
  dragArea: string | null;
  dragPointer: TextSelectionPoint | null;
  scrolled: ScrolledSelection | null;
  progress: ScrollProgress;
  /** A single press that has not left its cell. */
  clicked: boolean;
  /** Reads the text of the nodes a frame was drawn from. */
  source: TextSelectionSourceLookup | undefined;
  lastClick: TextSelectionPoint | null;
  lastClickCount: number;
  lastClickAt: number;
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
    ends: undefined,
    granularity,
    dragAnchor: null,
    dragRange: null,
    dragGap: null,
    dragging: false,
    scroller: undefined,
    dragArea: null,
    dragPointer: null,
    scrolled: null,
    progress: noProgress(),
    clicked: false,
    source: undefined,
    lastClick: null,
    lastClickCount: 0,
    lastClickAt: 0,
    active,
    focused,
    revision: 0n,
    listenerFailure: null,
    disposed: false,
    subscriptionCount: 0,
  };
}
