import {
  invalidInput,
  TEXT_LIMIT_EXPECTED,
  type ControllerError,
  type ControllerResult,
} from "./shared.ts";
import {
  backspaceStart,
  cursorBoundary,
  floorGraphemeBoundary,
  nextBoundary,
  previousBoundary,
} from "./text-input-graphemes.ts";
import type { DeleteKind } from "./text-input-commands.ts";
import {
  findWordBackward,
  findWordForward,
  lineIndexAt,
  type TextInputNavigationCache,
  type TextInputWordPolicy,
  wordRangeAt,
} from "./text-input-navigation.ts";
import type { TextInputHistory, TextHistory } from "./text-input-history.ts";
import type { TextInputMetricsCache } from "./text-input-metrics.ts";
import type { TextInputClipboardWriter, TextInputSnapshot } from "./text-input.ts";
import { success, failure } from "../runtime/result.ts";

export interface TextInputEditContext {
  readonly snapshot: TextInputSnapshot;
  readonly metrics: TextInputMetricsCache;
  readonly navigation: TextInputNavigationCache;
  readonly wordPolicy: TextInputWordPolicy;
  readonly compositionActive: boolean;
  readonly history: TextInputHistory;
  readonly historySnapshot: () => TextHistory;
  readonly active: (operation: string) => ControllerResult<true>;
  readonly setAnchor: (anchor: number) => void;
  readonly setPreferredColumn: (column: number | undefined) => void;
  readonly commitState: (next: TextInputSnapshot) => ControllerResult<TextInputSnapshot>;
  readonly textState: (
    value: string,
    cursor: number,
    anchor: number,
    focused: boolean,
    boundaries?: readonly number[],
  ) => TextInputSnapshot;
}

export function setTextInputValue(
  context: TextInputEditContext,
  value: string,
  undoable = true,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.set-value");
  if (!active.ok) return active;
  const blocked = compositionError(context, "input.set-value");
  if (blocked !== undefined) return failure(blocked);
  if (typeof value !== "string") {
    return failure(invalidInput("input.set-value", typeof value, "text"));
  }
  if (value.length > context.snapshot.maxLength) {
    return failure(invalidInput("input.set-value", String(value.length), TEXT_LIMIT_EXPECTED));
  }
  if (!value.isWellFormed()) {
    return failure(
      invalidInput("input.set-value", "malformed UTF-16 text", "well-formed UTF-16 text"),
    );
  }
  if (value === context.snapshot.value) return success(context.snapshot);
  if (undoable) context.history.pushUndo(context.historySnapshot());
  context.setAnchor(value.length);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(value, value.length, value.length, context.snapshot.focused),
  );
}

export function setTextInputReadOnly(
  context: TextInputEditContext,
  readOnly: boolean,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.set-read-only");
  if (!active.ok) return active;
  if (typeof readOnly !== "boolean")
    return failure(invalidInput("input.set-read-only", typeof readOnly, "a boolean"));
  if (context.snapshot.readOnly === readOnly) return success(context.snapshot);
  if (context.compositionActive)
    return failure(invalidInput("input.set-read-only", "active composition", "no composition"));
  return context.commitState(
    Object.freeze({
      ...context.snapshot,
      revision: context.snapshot.revision + 1n,
      readOnly,
    }),
  );
}

export function setTextInputSelection(
  context: TextInputEditContext,
  start: number,
  end: number,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.set-selection");
  if (!active.ok) return active;
  const blocked = compositionError(context, "input.set-selection");
  if (blocked !== undefined) return failure(blocked);
  if (context.snapshot.disabled) return success(context.snapshot);
  const value = context.snapshot.value;
  const boundaries = context.metrics.get(value).boundaries;
  if (
    !isCursorBoundary(start, value.length, boundaries) ||
    !isCursorBoundary(end, value.length, boundaries)
  ) {
    return failure(
      invalidInput(
        "input.set-selection",
        `${start},${end}`,
        "integer offsets at grapheme boundaries",
      ),
    );
  }
  context.setAnchor(start);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(value, end, start, context.snapshot.focused, boundaries),
  );
}

export function selectTextInputWordAt(
  context: TextInputEditContext,
  offset: number,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.select-word");
  if (!active.ok) return active;
  const blocked = compositionError(context, "input.select-word");
  if (blocked !== undefined) return failure(blocked);
  if (context.snapshot.disabled) return success(context.snapshot);
  const value = context.snapshot.value;
  const boundaries = context.metrics.get(value).boundaries;
  if (!isCursorBoundary(offset, value.length, boundaries)) {
    return failure(
      invalidInput("input.select-word", String(offset), "an integer grapheme boundary"),
    );
  }
  const text = context.metrics.layoutText(value);
  const range = wordRangeAt(text, offset, context.navigation.words(text), context.wordPolicy);
  if (range === undefined) return success(context.snapshot);
  context.setAnchor(range.start);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(value, range.end, range.start, context.snapshot.focused),
  );
}

export function selectTextInputLineAt(
  context: TextInputEditContext,
  offset: number,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.select-line");
  if (!active.ok) return active;
  const blocked = compositionError(context, "input.select-line");
  if (blocked !== undefined) return failure(blocked);
  if (context.snapshot.disabled) return success(context.snapshot);
  const value = context.snapshot.value;
  const boundaries = context.metrics.get(value).boundaries;
  if (!isCursorBoundary(offset, value.length, boundaries)) {
    return failure(
      invalidInput("input.select-line", String(offset), "an integer grapheme boundary"),
    );
  }
  const lines = context.navigation.lines(context.metrics.layoutText(value));
  const line = lines[lineIndexAt(lines, offset)];
  if (line === undefined) return success(context.snapshot);
  context.setAnchor(line.start);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(value, line.end, line.start, context.snapshot.focused),
  );
}

export function pasteTextInput(
  context: TextInputEditContext,
  text: string,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.paste");
  if (!active.ok) return active;
  const blocked = compositionError(context, "input.paste");
  if (blocked !== undefined) return failure(blocked);
  if (context.snapshot.disabled || context.snapshot.readOnly) return success(context.snapshot);
  return insertTextInput(context, text, "input.paste");
}

export function copyTextInput(context: TextInputEditContext): ControllerResult<string> {
  const active = context.active("input.copy");
  if (!active.ok) return active;
  const blocked = compositionError(context, "input.copy");
  if (blocked !== undefined) return failure(blocked);
  return success(context.snapshot.selectedText);
}

export function cutTextInput(
  context: TextInputEditContext,
  writer: TextInputClipboardWriter,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.cut");
  if (!active.ok) return active;
  const blocked = compositionError(context, "input.cut");
  if (blocked !== undefined) return failure(blocked);
  if (context.snapshot.disabled || context.snapshot.readOnly) return success(context.snapshot);
  if (typeof writer !== "function") {
    return failure(invalidInput("input.cut", typeof writer, "a clipboard writer function"));
  }
  if (context.snapshot.selectionStart === context.snapshot.selectionEnd) {
    return success(context.snapshot);
  }
  let accepted: boolean;
  try {
    accepted = writer(context.snapshot.selectedText) === true;
  } catch {
    return failure(
      invalidInput("input.cut", "clipboard writer threw", "a non-throwing clipboard writer"),
    );
  }
  if (!accepted) return success(context.snapshot);
  return deleteTextInputRange(
    context,
    context.snapshot.selectionStart,
    context.snapshot.selectionEnd,
  );
}

export function insertTextInput(
  context: TextInputEditContext,
  text: string,
  operation = "input.insert",
): ControllerResult<TextInputSnapshot> {
  if (typeof text !== "string") return failure(invalidInput(operation, typeof text, "text"));
  if (text.length === 0) return success(context.snapshot);
  if (!text.isWellFormed()) {
    return failure(invalidInput(operation, "malformed UTF-16 text", "well-formed UTF-16 text"));
  }
  const { selectionStart, selectionEnd, value } = context.snapshot;
  const retainedLength = selectionStart + value.length - selectionEnd;
  if (text.length > context.snapshot.maxLength - retainedLength) {
    return failure(
      invalidInput(operation, String(retainedLength + text.length), TEXT_LIMIT_EXPECTED),
    );
  }
  const before = value.slice(0, selectionStart);
  const after = value.slice(selectionEnd);
  const nextValue = `${before}${text}${after}`;
  const cursor = before.length + text.length;
  // A paste and a new line are steps of their own; keystrokes join the run.
  if (operation === "input.paste" || text.includes("\n")) {
    context.history.pushUndo(context.historySnapshot());
  } else {
    // Each word typed is a step: one undo takes back the last word, not the sentence.
    const startsWord =
      /\s/u.test(context.metrics.layoutText(before).slice(-1)) && !/^\s/u.test(text);
    context.history.pushRun(
      context.historySnapshot(),
      "insert",
      { value: nextValue, cursor },
      startsWord,
    );
  }
  const metrics = context.metrics.edit(value, nextValue, selectionStart, selectionEnd, text);
  context.setAnchor(cursor);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(nextValue, cursor, cursor, true, metrics.boundaries),
  );
}

export function deleteTextInputRange(
  context: TextInputEditContext,
  start: number,
  end: number,
  run?: "delete-backward" | "delete-forward",
): ControllerResult<TextInputSnapshot> {
  const value = context.snapshot.value;
  const nextValue = `${value.slice(0, start)}${value.slice(end)}`;
  if (run === undefined) context.history.pushUndo(context.historySnapshot());
  else context.history.pushRun(context.historySnapshot(), run, { value: nextValue, cursor: start });
  const nextMetrics = context.metrics.edit(value, nextValue, start, end, "");
  context.setAnchor(start);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(nextValue, start, start, true, nextMetrics.boundaries),
  );
}

function compositionError(
  context: TextInputEditContext,
  operation: string,
): ControllerError | undefined {
  return context.compositionActive
    ? invalidInput(operation, "active composition", "end or cancel composition first")
    : undefined;
}

function isCursorBoundary(offset: number, length: number, boundaries: readonly number[]): boolean {
  return (
    Number.isInteger(offset) &&
    offset >= 0 &&
    offset <= length &&
    cursorBoundary(boundaries, offset) === offset
  );
}

/** The text a delete command takes: the selection, else what `kind` names from the caret. */
export function deletionRange(
  kind: DeleteKind,
  snapshot: TextInputSnapshot,
  boundaries: readonly number[],
  {
    metrics,
    navigation,
    wordPolicy,
  }: Readonly<{
    readonly metrics: TextInputMetricsCache;
    readonly navigation: TextInputNavigationCache;
    readonly wordPolicy: TextInputWordPolicy;
  }>,
): Readonly<{ readonly start: number; readonly end: number }> {
  const { cursor, selectionStart, selectionEnd, value } = snapshot;
  const text = metrics.layoutText(value);
  let start = selectionStart;
  let end = selectionEnd;
  if (start === end) {
    if (kind === "delete-backward") {
      const previous = previousBoundary(boundaries, cursor);
      // Taking one accent would leave the same bullets.
      start = metrics.masked ? previous : backspaceStart(value, previous, cursor);
    } else if (kind === "delete-forward") end = nextBoundary(boundaries, cursor);
    else if (kind === "delete-word-backward") {
      start = findWordBackward(text, cursor, navigation.words(text), wordPolicy);
    } else if (kind === "delete-word-forward") {
      end = findWordForward(text, cursor, navigation.words(text), wordPolicy);
    } else {
      const lines = navigation.lines(text);
      const line = lines[lineIndexAt(lines, cursor)];
      if (line !== undefined) {
        if (kind === "delete-line-backward") start = line.start;
        else end = line.end;
      }
    }
  }
  // Backspace may stop inside a cluster (it takes one accent, not the letter).
  if (kind !== "delete-backward") start = floorGraphemeBoundary(boundaries, start);
  end =
    kind === "delete-line-forward"
      ? floorGraphemeBoundary(boundaries, end)
      : cursorBoundary(boundaries, end);
  return { start, end };
}
