import {
  documentError,
  type DocumentError,
  type DocumentRange,
  type DocumentResult,
} from "./document-source.ts";
import type { DocumentEditorController } from "./document-editor.ts";
import {
  cursorBoundary,
  graphemeMetrics,
  graphemeBoundaries,
  nextBoundary,
  previousBoundary,
} from "./text-input-graphemes.ts";
import type { MovementKind } from "./text-input-commands.ts";
import {
  cursorAtCellColumn,
  DEFAULT_TEXT_INPUT_WORD_POLICY,
  findWordBackward,
  findWordForward,
  lineCellColumn,
  type TextInputWordPolicy,
} from "./text-input-navigation.ts";
import { success, failure } from "../runtime/result.ts";

const MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW = 65_536;

export interface DocumentInputNavigationState {
  readonly cursor: number;
  readonly anchor: number;
  readonly preferredColumn: number | undefined;
}

export function moveDocumentInput(
  editor: DocumentEditorController,
  state: DocumentInputNavigationState,
  kind: MovementKind,
  extend: boolean,
  wordPolicy: TextInputWordPolicy = DEFAULT_TEXT_INPUT_WORD_POLICY,
): DocumentResult<DocumentInputNavigationState> {
  const hasSelection = state.anchor !== state.cursor;
  if (hasSelection && !extend) {
    const left =
      kind === "left" || kind === "word-left" || kind === "home" || kind === "document-home";
    const cursor = left
      ? Math.min(state.anchor, state.cursor)
      : Math.max(state.anchor, state.cursor);
    return success({ cursor, anchor: cursor, preferredColumn: undefined });
  }
  let target: DocumentResult<number>;
  let nextPreferredColumn: number | undefined;
  if (kind === "left") target = documentInputBoundary(editor, state.cursor, "left");
  else if (kind === "right") target = documentInputBoundary(editor, state.cursor, "right");
  else if (kind === "word-left")
    target = documentInputWordBoundary(editor, state.cursor, "left", wordPolicy);
  else if (kind === "word-right")
    target = documentInputWordBoundary(editor, state.cursor, "right", wordPolicy);
  else if (kind === "document-home") target = success(0);
  else if (kind === "document-end") target = success(editor.snapshot.length);
  else if (kind === "home") target = documentInputLineBoundary(editor, state.cursor, "start");
  else if (kind === "end") target = documentInputLineBoundary(editor, state.cursor, "end");
  else {
    const vertical = verticalTarget(editor, state, kind);
    if (!vertical.ok) return vertical;
    target = success(vertical.value.cursor);
    nextPreferredColumn = vertical.value.column;
  }
  if (!target.ok) return target;
  const validTarget = documentInputValidateOffset(editor, target.value, "editor-input.move");
  if (!validTarget.ok) return validTarget;
  const preferredColumn = kind === "up" || kind === "down" ? nextPreferredColumn : undefined;
  return success({
    cursor: target.value,
    anchor: extend ? state.anchor : target.value,
    preferredColumn,
  });
}

function verticalTarget(
  editor: DocumentEditorController,
  state: DocumentInputNavigationState,
  kind: "up" | "down",
): DocumentResult<{ readonly cursor: number; readonly column: number }> {
  const start = documentInputLineBoundary(editor, state.cursor, "start");
  if (!start.ok) return start;
  const end = documentInputLineBoundary(editor, state.cursor, "end");
  if (!end.ok) return end;
  let column = state.preferredColumn;
  if (column === undefined) {
    const currentLine = documentInputLineMetrics(
      editor,
      start.value,
      end.value,
      "editor-input.move",
    );
    if (!currentLine.ok) return currentLine;
    column = lineCellColumn(
      currentLine.value.metrics.boundaries,
      currentLine.value.metrics.widths,
      { start: 0, end: currentLine.value.text.length },
      state.cursor - start.value,
      currentLine.value.text,
    );
  }
  if (kind === "up") {
    if (start.value === 0) return success({ cursor: 0, column });
    const previousEnd = start.value - 1;
    const previousStart = documentInputLineBoundary(editor, previousEnd, "start");
    if (!previousStart.ok) return previousStart;
    const previousLine = documentInputLineMetrics(
      editor,
      previousStart.value,
      previousEnd,
      "editor-input.move",
    );
    if (!previousLine.ok) return previousLine;
    return success({
      cursor:
        previousStart.value +
        cursorAtCellColumn(
          previousLine.value.metrics.boundaries,
          previousLine.value.metrics.widths,
          { start: 0, end: previousLine.value.text.length },
          column,
          previousLine.value.text,
        ),
      column,
    });
  }
  if (end.value >= editor.snapshot.length) return success({ cursor: end.value, column });
  const nextStart = end.value + 1;
  const nextEnd = documentInputLineBoundary(editor, nextStart, "end");
  if (!nextEnd.ok) return nextEnd;
  const nextLine = documentInputLineMetrics(editor, nextStart, nextEnd.value, "editor-input.move");
  if (!nextLine.ok) return nextLine;
  return success({
    cursor:
      nextStart +
      cursorAtCellColumn(
        nextLine.value.metrics.boundaries,
        nextLine.value.metrics.widths,
        { start: 0, end: nextLine.value.text.length },
        column,
        nextLine.value.text,
      ),
    column,
  });
}

function documentInputLineMetrics(
  editor: DocumentEditorController,
  start: number,
  end: number,
  operation: string,
): DocumentResult<{
  readonly text: string;
  readonly metrics: ReturnType<typeof graphemeMetrics>;
}> {
  const text = editor.readText({ start, end });
  if (!text.ok) return text;
  try {
    return success({ text: text.value, metrics: graphemeMetrics(text.value) });
  } catch (cause: unknown) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["well-formed Unicode text"],
        [cause instanceof Error ? cause.name : typeof cause],
        "repair the document text before moving the caret",
      ),
    );
  }
}

export function documentInputBoundary(
  editor: DocumentEditorController,
  offset: number,
  direction: "left" | "right",
): DocumentResult<number> {
  if (offset === 0 || offset >= editor.snapshot.length) return success(offset);
  const window = documentInputGraphemeWindow(editor, offset, "editor-input.boundary");
  if (!window.ok) return window;
  const local = offset - window.value.start;
  if (cursorBoundary(window.value.boundaries, local) !== local) {
    return documentInputGraphemeBoundaryFailure("editor-input.boundary", offset);
  }
  if (direction === "left") {
    const previous = previousBoundary(window.value.boundaries, local);
    if (previous === 0 && window.value.start > 0) {
      return failure(documentInputNavigationLimit("editor-input.boundary"));
    }
    return success(window.value.start + previous);
  }
  const next = nextBoundary(window.value.boundaries, local);
  if (next === window.value.end - window.value.start && window.value.end < editor.snapshot.length) {
    return failure(documentInputNavigationLimit("editor-input.boundary"));
  }
  return success(window.value.start + next);
}

export function documentInputLineBoundary(
  editor: DocumentEditorController,
  offset: number,
  side: "start" | "end",
): DocumentResult<number> {
  const limit = Math.min(editor.source.maxWindowLength, MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW);
  if (side === "start") {
    const start = Math.max(0, offset - limit);
    const text = editor.readText({ start, end: offset });
    if (!text.ok) return text;
    const newline = text.value.lastIndexOf("\n");
    if (newline < 0 && start > 0)
      return failure(documentInputNavigationLimit("editor-input.line-start"));
    return success(start + newline + 1);
  }
  const end = Math.min(editor.snapshot.length, offset + limit);
  const text = editor.readText({ start: offset, end });
  if (!text.ok) return text;
  const newline = text.value.indexOf("\n");
  if (newline < 0 && end < editor.snapshot.length) {
    return failure(documentInputNavigationLimit("editor-input.line-end"));
  }
  return success(offset + (newline < 0 ? text.value.length : newline));
}

export function documentInputWordBoundary(
  editor: DocumentEditorController,
  offset: number,
  direction: "left" | "right",
  wordPolicy: TextInputWordPolicy = DEFAULT_TEXT_INPUT_WORD_POLICY,
): DocumentResult<number> {
  const limit = Math.min(editor.source.maxWindowLength, MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW);
  if (direction === "left") {
    const start = Math.max(0, offset - limit);
    const text = editor.readText({ start, end: offset });
    if (!text.ok) return text;
    const index = findWordBackward(text.value, text.value.length, undefined, wordPolicy);
    if (index === 0 && start > 0)
      return failure(documentInputNavigationLimit("editor-input.word-left"));
    return success(start + index);
  }
  const end = Math.min(editor.snapshot.length, offset + limit);
  const text = editor.readText({ start: offset, end });
  if (!text.ok) return text;
  const index = findWordForward(text.value, 0, undefined, wordPolicy);
  if (index === text.value.length && end < editor.snapshot.length) {
    return failure(documentInputNavigationLimit("editor-input.word-right"));
  }
  return success(offset + index);
}

export function documentInputValidateOffset(
  editor: DocumentEditorController,
  offset: number,
  operation: string,
): DocumentResult<true> {
  const length = editor.snapshot.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > length) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        [`a UTF-16 offset within [0, ${length}]`],
        [String(offset)],
        "set the caret to a bounded document offset",
      ),
    );
  }
  if (offset === 0 || offset === length) return success(true);
  const window = documentInputGraphemeWindow(editor, offset, operation);
  if (!window.ok) return window;
  const local = offset - window.value.start;
  if (cursorBoundary(window.value.boundaries, local) !== local) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a Unicode grapheme boundary"],
        [String(offset)],
        "place the caret before or after the complete grapheme",
      ),
    );
  }
  if (
    (local === 0 && window.value.start > 0) ||
    (local === window.value.end - window.value.start && window.value.end < length)
  ) {
    return failure(documentInputNavigationLimit(operation));
  }
  return success(true);
}

/** Snap a post-edit caret to the next complete grapheme boundary. */
export function documentInputCeilingBoundary(
  editor: DocumentInputReader,
  offset: number,
  operation: string,
): DocumentResult<number> {
  const length = editor.snapshot.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > length) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        [`a UTF-16 offset within [0, ${length}]`],
        [String(offset)],
        "set the caret to a bounded document offset",
      ),
    );
  }
  if (offset === 0 || offset === length) return success(offset);
  const window = documentInputGraphemeWindow(editor, offset, operation);
  if (!window.ok) return window;
  return success(
    window.value.start + cursorBoundary(window.value.boundaries, offset - window.value.start),
  );
}

/** Snap a post-edit range start to the previous complete grapheme boundary. */
export function documentInputFloorBoundary(
  editor: DocumentInputReader,
  offset: number,
  operation: string,
): DocumentResult<number> {
  const length = editor.snapshot.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > length) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        [`a UTF-16 offset within [0, ${length}]`],
        [String(offset)],
        "set the caret to a bounded document offset",
      ),
    );
  }
  if (offset === 0 || offset === length) return success(offset);
  const window = documentInputGraphemeWindow(editor, offset, operation);
  if (!window.ok) return window;
  const local = offset - window.value.start;
  const ceiling = cursorBoundary(window.value.boundaries, local);
  return success(
    window.value.start +
      (ceiling === local ? local : previousBoundary(window.value.boundaries, local)),
  );
}

interface DocumentInputEditHistory {
  readonly beforeRange: DocumentRange;
  readonly beforeText: string;
  readonly afterRange: DocumentRange;
  readonly afterText: string;
  readonly cursor: number;
}

export interface PreparedDocumentInputEdit {
  readonly revision: bigint;
  readonly history: DocumentInputEditHistory;
}

interface DocumentInputReader {
  readonly snapshot: Readonly<{ readonly length: number }>;
  readonly source: Readonly<{ readonly maxWindowLength: number }>;
  readText(range: DocumentRange): DocumentResult<string>;
}

export function prepareEditHistory(
  editor: DocumentEditorController,
  range: DocumentRange,
  text: string,
  compositionCursor: number,
): DocumentResult<PreparedDocumentInputEdit> {
  const revision = editor.snapshot.revision;
  const before = editor.readText(range, revision);
  if (!before.ok) return before;
  if (before.value === text) {
    return success({
      revision,
      history: {
        beforeRange: range,
        beforeText: before.value,
        afterRange: { start: range.start, end: range.start + text.length },
        afterText: text,
        cursor: range.start + compositionCursor,
      },
    });
  }
  const preview = editPreview(editor, range, text, revision);
  const afterStart = documentInputFloorBoundary(preview, range.start, "editor-input.insert");
  if (!afterStart.ok) return afterStart;
  const afterEnd = documentInputCeilingBoundary(
    preview,
    range.start + text.length,
    "editor-input.insert",
  );
  if (!afterEnd.ok) return afterEnd;
  const afterRange = { start: afterStart.value, end: afterEnd.value };
  const after = preview.readText(afterRange);
  if (!after.ok) return after;
  const insertedOffset = range.start - afterRange.start;
  const beforeRange = {
    start: afterRange.start,
    end: afterRange.end - (text.length - (range.end - range.start)),
  };
  const cursor = documentInputCeilingBoundary(
    preview,
    range.start + compositionCursor,
    "editor-input.insert",
  );
  if (!cursor.ok) return cursor;
  return success({
    revision,
    history: Object.freeze({
      beforeRange,
      beforeText:
        after.value.slice(0, insertedOffset) +
        before.value +
        after.value.slice(insertedOffset + text.length),
      afterRange,
      afterText: after.value,
      cursor: cursor.value,
    }),
  });
}

function editPreview(
  editor: DocumentEditorController,
  range: DocumentRange,
  text: string,
  expectedRevision: bigint,
): DocumentInputReader {
  const insertedEnd = range.start + text.length;
  const length = editor.snapshot.length + text.length - (range.end - range.start);
  return {
    snapshot: { length },
    source: editor.source,
    readText(requested) {
      let value = "";
      const prefixEnd = Math.min(requested.end, range.start);
      if (requested.start < prefixEnd) {
        const prefix = editor.readText(
          { start: requested.start, end: prefixEnd },
          expectedRevision,
        );
        if (!prefix.ok) return prefix;
        value += prefix.value;
      }
      const textStart = Math.max(requested.start, range.start);
      const textEnd = Math.min(requested.end, insertedEnd);
      if (textStart < textEnd) value += text.slice(textStart - range.start, textEnd - range.start);
      if (requested.end > insertedEnd) {
        const suffixStart = Math.max(requested.start, insertedEnd);
        const suffix = editor.readText(
          {
            start: range.end + suffixStart - insertedEnd,
            end: range.end + requested.end - insertedEnd,
          },
          expectedRevision,
        );
        if (!suffix.ok) return suffix;
        value += suffix.value;
      }
      return success(value);
    },
  };
}

export function documentInputValidateCompositionCursor(
  cursor: number | undefined,
  text: string,
  operation: string,
): DocumentResult<number> {
  const resolved = cursor ?? text.length;
  if (!Number.isSafeInteger(resolved) || resolved < 0 || resolved > text.length) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a UTF-16 cursor within the committed composition"],
        [String(resolved)],
        "provide a bounded composition cursor",
      ),
    );
  }
  let boundaries: readonly number[];
  try {
    boundaries = graphemeBoundaries(text);
  } catch (cause: unknown) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["well-formed Unicode composition text"],
        [cause instanceof Error ? cause.name : typeof cause],
        "repair the composition text before committing it",
      ),
    );
  }
  if (cursorBoundary(boundaries, resolved) !== resolved) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a Unicode grapheme boundary"],
        [String(resolved)],
        "place the composition cursor before or after the complete grapheme",
      ),
    );
  }
  return success(resolved);
}

export function documentInputValidateCompositionSelection(
  start: number | undefined,
  end: number | undefined,
  text: string,
  operation: string,
): DocumentResult<Readonly<{ readonly selectionStart: number; readonly selectionEnd: number }>> {
  const resolvedStart = documentInputValidateCompositionCursor(start, text, operation);
  if (!resolvedStart.ok) return resolvedStart;
  const resolvedEnd = documentInputValidateCompositionCursor(end, text, operation);
  if (!resolvedEnd.ok) return resolvedEnd;
  if (resolvedStart.value > resolvedEnd.value) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a non-reversed preedit selection"],
        [`${resolvedStart.value},${resolvedEnd.value}`],
        "provide a selection whose start does not exceed its end",
      ),
    );
  }
  return success(
    Object.freeze({ selectionStart: resolvedStart.value, selectionEnd: resolvedEnd.value }),
  );
}

function documentInputGraphemeWindow(
  editor: DocumentInputReader,
  offset: number,
  operation: string,
): DocumentResult<{
  readonly start: number;
  readonly end: number;
  readonly boundaries: readonly number[];
}> {
  const length = editor.snapshot.length;
  const limit = Math.min(editor.source.maxWindowLength, MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW);
  const half = Math.max(1, Math.floor(limit / 2));
  const start = Math.max(0, Math.min(offset - half, Math.max(0, length - limit)));
  const end = Math.min(length, start + limit);
  const text = editor.readText({ start, end });
  if (!text.ok) return text;
  try {
    return success({ start, end, boundaries: graphemeBoundaries(text.value) });
  } catch (cause: unknown) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["well-formed Unicode text"],
        [cause instanceof Error ? cause.name : typeof cause],
        "repair the document text before moving the caret",
      ),
    );
  }
}

function documentInputGraphemeBoundaryFailure(
  operation: string,
  offset: number,
): DocumentResult<number> {
  return failure(
    documentError(
      "invalid-input",
      operation,
      ["a Unicode grapheme boundary"],
      [String(offset)],
      "place the caret before or after the complete grapheme",
    ),
  );
}

function documentInputNavigationLimit(operation: string): DocumentError {
  return documentError(
    "limit-exceeded",
    operation,
    ["a navigation boundary within the bounded source window"],
    ["boundary not found"],
    "provide a smaller line or use a document range edit",
  );
}
