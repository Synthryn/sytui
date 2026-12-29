import { useLayoutEffect, useRef } from "react";
import type { SliderState } from "react-stately/useSliderState";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, PointerEvent } from "../shared/events.ts";
import { useEvent } from "../shared/utils.ts";

/** Where the pointer is on the track: 0 to 1 from the minimum, and the cell it is in. */
interface TrackPoint {
  fraction: number;
  cell: number;
  length: number;
}

export interface TrackPointerInput {
  state: SliderState;
  thumbs: ReadonlyMap<number, DirectHandle>;
  track: { readonly current: DirectHandle | null };
  isDisabled: boolean;
  horizontal: boolean;
  mirrored: boolean;
  /** The thumb may stand between two columns. */
  fine: boolean;
}

/** A press moves the nearest thumb, which then follows the pointer until release, wherever it is. */
export function useTrackPointer(input: TrackPointerInput) {
  const { state, thumbs, track, isDisabled, horizontal, mirrored, fine } = input;
  const dragging = useRef<number | null>(null);
  /** The position along the track last acted on. */
  const reached = useRef(0);

  /** By cell index and the fraction of the cell where the terminal reports one; null before the track is placed. */
  const locate = (event: PointerEvent): TrackPoint | null => {
    const rect = track.current?.getRect();
    if (rect === null || rect === undefined) return null;
    const length = horizontal ? rect.width : rect.height;
    const cell = horizontal ? event.column - rect.column : event.row - rect.row;
    const within = (horizontal ? event.columnFraction : event.rowFraction) ?? 0.5;
    const along = length > 1 ? Math.min(1, Math.max(0, (cell + within - 0.5) / (length - 1))) : 0;
    return { fraction: horizontal !== mirrored ? along : 1 - along, cell, length };
  };
  const onPointerDown = useEvent((event: PointerEvent): void => {
    if (isDisabled || event.button !== "primary") return;
    const at = locate(event);
    if (at === null) return;
    let index = -1;
    let best = Infinity;
    state.values.forEach((_, thumb) => {
      if (!state.isThumbEditable(thumb)) return;
      const here = state.getThumbPercent(thumb);
      const distance = Math.abs(here - at.fraction);
      // Thumbs at the same value: the one on the side of the pointer moves.
      if (distance < best || (distance === best && at.fraction > here)) {
        index = thumb;
        best = distance;
      }
    });
    if (index === -1) return;
    dragging.current = index;
    reached.current = at.fraction;
    state.setThumbDragging(index, true);
    thumbs.get(index)?.focus();
    // A press on the thumb's own cell grabs it where it is rather than snapping it to the cell centre.
    const percentOf = state.getThumbPercent(index);
    const along = horizontal !== mirrored ? percentOf : 1 - percentOf;
    const position = along * (at.length - 1);
    // A thumb between two columns covers both.
    const onThumb = fine ? Math.abs(position - at.cell) < 1 : Math.round(position) === at.cell;
    if (!onThumb) state.setThumbPercent(index, at.fraction);
  });
  const onPointerMove = useEvent((event: PointerEvent): void => {
    const index = dragging.current;
    if (index === null) return;
    const at = locate(event);
    if (at === null) return;
    reached.current = at.fraction;
    state.setThumbPercent(index, at.fraction);
  });
  const release = useEvent((): void => {
    const index = dragging.current;
    if (index === null) return;
    dragging.current = null;
    state.setThumbDragging(index, false);
  });
  // The release says where the drag ended: Kitty reports no motion outside its window.
  const onPointerUp = useEvent((event: PointerEvent): void => {
    // A release where the last move was must not report the same value twice.
    if (locate(event)?.fraction !== reached.current) onPointerMove(event);
    release();
  });
  useLayoutEffect(() => {
    if (isDisabled) release();
  }, [isDisabled, release]);
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: release };
}

/** `onKeyDown` of the thumb at `index`: arrows step, Page keys and Shift step further, Home and End jump. */
export function thumbKeys(
  state: SliderState,
  index: number,
  { isDisabled, mirrored }: { isDisabled: boolean; mirrored: boolean },
): (event: KeyboardEvent) => void {
  return (event) => {
    const plain = !event.modifiers.some((key) => ["ctrl", "alt", "meta", "super"].includes(key));
    const move = (run: () => void): void => {
      event.preventDefault();
      // Dragging brackets the change so `onChangeEnd` fires once per key.
      state.setThumbDragging(index, true);
      run();
      state.setThumbDragging(index, false);
    };
    if (plain && !isDisabled) {
      const increase = mirrored ? "ArrowLeft" : "ArrowRight";
      const decrease = mirrored ? "ArrowRight" : "ArrowLeft";
      // Shift makes an arrow key as large as a Page key.
      const by = event.modifiers.includes("shift") ? state.pageSize : state.step;
      if (event.key === increase || event.key === "ArrowUp")
        move(() => state.incrementThumb(index, by));
      else if (event.key === decrease || event.key === "ArrowDown")
        move(() => state.decrementThumb(index, by));
      else if (event.key === "PageUp") move(() => state.incrementThumb(index, state.pageSize));
      else if (event.key === "PageDown") move(() => state.decrementThumb(index, state.pageSize));
      else if (event.key === "Home")
        move(() => state.setThumbValue(index, state.getThumbMinValue(index)));
      else if (event.key === "End")
        move(() => state.setThumbValue(index, state.getThumbMaxValue(index)));
    }
    event.continuePropagation();
  };
}
