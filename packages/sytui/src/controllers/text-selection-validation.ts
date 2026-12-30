import type { TextInputWordPolicy } from "./text-input-navigation.ts";
import type { TextSelectionFrame } from "./text-selection-frame.ts";
import type {
  TextSelectionGranularity,
  TextSelectionPoint,
  TextSelectionPointerInput,
  TextSelectionRange,
} from "./text-selection-snapshot.ts";

export function normalizeWordPolicy(value: TextInputWordPolicy): TextInputWordPolicy {
  if (value !== "unicode" && value !== "whitespace") {
    throw new TypeError("text selection word policy must be unicode or whitespace");
  }
  return value;
}

export function normalizeGranularity(value: TextSelectionGranularity): TextSelectionGranularity {
  if (value !== "cell" && value !== "word" && value !== "line") {
    throw new TypeError("text selection granularity must be cell, word, or line");
  }
  return value;
}

export function normalizeSelection(
  selection: TextSelectionRange | null,
  frame: TextSelectionFrame | null,
): TextSelectionRange | null {
  if (selection === null || frame === null) return null;
  const anchor = checkedPoint(selection.anchor, frame);
  const extent = checkedPoint(selection.extent, frame);
  return anchor === null || extent === null
    ? null
    : Object.freeze({ ...selection, anchor, extent });
}

/** The cell a point selects from: inside the frame, and for tall text in the row that holds it. */
export function checkedPoint(
  point: TextSelectionPoint,
  frame: TextSelectionFrame | null,
): TextSelectionPoint | null {
  if (
    point === null ||
    typeof point !== "object" ||
    !Number.isSafeInteger(point.column) ||
    !Number.isSafeInteger(point.row) ||
    frame === null
  )
    return null;
  const column = Math.min(Math.max(0, point.column), frame.columns - 1);
  const row = Math.min(Math.max(0, point.row), frame.rows - 1);
  // The last span at or above the point is the one drawn over it.
  const over = frame.spans.findLast(
    (span) => span.row <= row && column >= span.column && column < span.column + span.width,
  );
  const covered = over !== undefined && row < over.row + (over.rows ?? 1);
  // Where a selection stands inside the cell's text stays with the point.
  return Object.freeze({ ...point, column, row: covered ? over.row : row });
}

export function validPointer(input: TextSelectionPointerInput): boolean {
  return (
    input !== null &&
    typeof input === "object" &&
    Number.isSafeInteger(input.column) &&
    Number.isSafeInteger(input.row) &&
    input.column >= 0 &&
    input.row >= 0 &&
    (input.action === undefined ||
      ["cancel", "move", "press", "release", "wheel"].includes(input.action))
  );
}
