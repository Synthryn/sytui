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
  return anchor === null || extent === null ? null : Object.freeze({ anchor, extent });
}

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
  return Object.freeze({
    column: Math.min(Math.max(0, point.column), frame.columns - 1),
    row: Math.min(Math.max(0, point.row), frame.rows - 1),
  });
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
