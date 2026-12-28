import { createContext } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { instanceOfHandle } from "../../react/direct/public-instance.ts";
import { fieldParts } from "../group/surface-press.ts";
import type { DateSegment as DateSegmentData } from "react-stately/useDateFieldState";

/** Punctuation that stays inside a number in bidirectional text; with a right-to-left mark it does not. */
const NUMBER_SEPARATOR = /^[./:-]+$/u;

const isNumber = (segment: DateSegmentData | undefined): boolean =>
  segment !== undefined && segment.type !== "literal" && segment.type !== "dayPeriod";

/** `[start, end)` of each run of segments that reads left to right inside a right-to-left row. */
export function leftToRightRuns(segments: readonly DateSegmentData[]): [number, number][] {
  const separates = (index: number): boolean =>
    segments[index]?.type === "literal" &&
    NUMBER_SEPARATOR.test(segments[index].text) &&
    isNumber(segments[index - 1]) &&
    isNumber(segments[index + 1]);
  const runs: [number, number][] = [];
  let isolated = 0;
  segments.forEach((segment, index) => {
    const last = runs.at(-1);
    if (last !== undefined && (isolated > 0 || separates(index) || separates(index - 1)))
      last[1] = index + 1;
    else runs.push([index, index + 1]);
    if (segment.type !== "literal") return;
    isolated += segment.text.match(/[\u2066-\u2068]/gu)?.length ?? 0;
    isolated -= segment.text.match(/\u2069/gu)?.length ?? 0;
  });
  return runs;
}

/** Focuses the part drawn right or left of another in the enclosing `DateInput` row. */
export const DateRowContext = createContext<
  ((from: DirectHandle, right: boolean) => boolean) | null
>(null);

const columnOf = (part: DirectHandle): number => part.getRect()?.column ?? 0;

/**
 * Focuses the part drawn next to `from` in its row, which in a mirrored row is not its neighbour
 * in the tree. False when `from` is the outermost part on that side.
 */
export function focusBeside(row: DirectHandle, from: DirectHandle, right: boolean): boolean {
  const root = instanceOfHandle(row);
  if (root === undefined) return false;
  const parts = fieldParts(root).toSorted((a, b) => columnOf(a) - columnOf(b));
  const at = parts.indexOf(from);
  if (at === -1) return false;
  const next = parts[at + (right ? 1 : -1)];
  next?.focus();
  return next !== undefined;
}
