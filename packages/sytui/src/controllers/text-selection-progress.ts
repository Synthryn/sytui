import type { TextSelectionFrame } from "./text-selection-frame.ts";
import type { TextSources } from "./text-selection-rows.ts";
import type { TextSelectionScrollArea } from "./text-selection-scroll.ts";

/** Steps to wait for a frame that shows what was asked, or that has rows seen before. */
export const PATIENCE = 6;

/** Steps to wait, once the drag is over, for the frame of the scroll that was asked for last. */
export const LAST_PATIENCE = 100;

export interface HeldFrame {
  readonly frame: TextSelectionFrame | null;
  readonly sources: TextSources;
  /** Where the area is in it: known once the next frame arrives or a step is made. */
  area: TextSelectionScrollArea | null;
}

/** What a scrolled drag waits for. */
export interface ScrollProgress {
  readonly frames: HeldFrame[];
  /** Rows asked for and not seen to move yet. */
  asked: number;
  /** Steps left until a scroll that moved nothing is asked for again. */
  patience: number;
  /** A frame that shares no row with the last one: another may still bring them back. */
  strange: HeldFrame | null;
  /** The texts in the last frame, which its elements may not outlive. */
  sources: TextSources;
  /** The offset of the last frame that was followed. */
  offset: number;
}

export const noProgress = (sources: TextSources = new Map()): ScrollProgress => ({
  frames: [],
  asked: 0,
  patience: 0,
  strange: null,
  sources,
  offset: 0,
});
