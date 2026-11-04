import type { FrameCell } from "@sytui/spec";

// Frame cells are frozen records of a few fields, and most cells repeat from
// one frame to the next. Sharing one frozen record per distinct cell lets the
// contract validator recognize a cell it has already admitted instead of
// re-checking thousands of identical records every frame.
const MAX_INTERNED_FRAME_CELLS = 16_384;
const interned = new Map<string, FrameCell>();

/** Return the shared frozen cell for `key`, building it on first use. */
export function internFrameCell(key: string, build: () => FrameCell): FrameCell {
  const known = interned.get(key);
  if (known !== undefined) return known;
  if (interned.size >= MAX_INTERNED_FRAME_CELLS) interned.clear();
  const cell = build();
  interned.set(key, cell);
  return cell;
}
