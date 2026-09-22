import type { DiffInput, DiffLineInput, DiffSource, NormalizedDiffLine } from "./diff-model.ts";
import { truncationRow } from "./diff-layout.ts";
import {
  boundedSpansText,
  boundedLine,
  DIFF_SPANS_TRUNCATION_MARKER,
  requireSpansContent,
  spansText,
} from "./diff-spans.ts";
import {
  admitExplicitSpans,
  createIntralineBudget,
  withIntralineSpans,
  type IntralineBudget,
} from "./diff-intraline.ts";
import {
  MAX_DIFF_LINES,
  MAX_DIFF_SOURCE_LENGTH,
  boundedText,
  normalizeKind,
  safeLineNumber,
} from "./diff-validation.ts";

export function resolveDiffInput(
  lines: readonly DiffLineInput[] | undefined,
  source: string | undefined,
  before: DiffSource | undefined,
  after: DiffSource | undefined,
): DiffInput {
  return resolveInput({
    ...(lines === undefined ? {} : { rows: lines }),
    ...(source === undefined ? {} : { source }),
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  });
}

function resolveInput(input: DiffInput): DiffInput {
  if (input.rows !== undefined) return input;
  if (input.source !== undefined) return { source: input.source };
  if (input.before !== undefined || input.after !== undefined) {
    return { before: input.before ?? "", after: input.after ?? "" };
  }
  return {};
}

export function normalizeRows(input: DiffInput, intraline: boolean): readonly NormalizedDiffLine[] {
  const budget = createIntralineBudget();
  if (input.rows !== undefined)
    return withIntralineSpans(normalizeStructuredRows(input.rows, budget), intraline, budget);
  if (input.source !== undefined) return normalizePatch(input.source, intraline, budget);
  if (input.before !== undefined || input.after !== undefined) {
    return compareSources(input.before ?? "", input.after ?? "", intraline, budget);
  }
  return [];
}

function normalizeStructuredRows(
  rows: readonly DiffLineInput[],
  budget: IntralineBudget,
): readonly NormalizedDiffLine[] {
  const normalized: NormalizedDiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  const limit = Math.min(rows.length, MAX_DIFF_LINES - 1);
  for (let index = 0; index < limit; index += 1) {
    const source = rows[index];
    if (source === undefined) continue;
    const row = normalizeStructuredRow(source, index, oldLine, newLine, budget);
    normalized.push(row);
    if (row.oldLine !== undefined) oldLine = row.oldLine + 1;
    else if (row.kind === "removed" || row.kind === "context") oldLine += 1;
    if (row.newLine !== undefined) newLine = row.newLine + 1;
    else if (row.kind === "added" || row.kind === "context") newLine += 1;
  }
  if (rows.length > limit) normalized.push(truncationRow(normalized.length));
  return Object.freeze(normalized);
}

function normalizeStructuredRow(
  source: DiffLineInput,
  index: number,
  oldLine: number,
  newLine: number,
  budget: IntralineBudget,
): NormalizedDiffLine {
  if (typeof source === "string") {
    return {
      id: index,
      kind: "context",
      content: boundedLine(source),
      oldLine,
      newLine,
    };
  }
  const kind = normalizeKind(source.kind ?? source.type);
  const sourceContent = source.content ?? source.text;
  const oldContent = source.oldContent === undefined ? undefined : boundedLine(source.oldContent);
  const newContent = source.newContent === undefined ? undefined : boundedLine(source.newContent);
  const spanAdmission = admitExplicitSpans(source.spans, sourceContent, budget);
  const fallbackSpansText =
    spanAdmission.fallback && sourceContent === undefined
      ? boundedSpansText(Array.isArray(source.spans) ? source.spans : [])
      : undefined;
  const content = boundedLine(
    sourceContent ??
      oldContent ??
      newContent ??
      (spanAdmission.spans === undefined
        ? fallbackSpansText === undefined
          ? ""
          : `${fallbackSpansText} ${DIFF_SPANS_TRUNCATION_MARKER}`
        : spansText(spanAdmission.spans)),
  );
  const spans =
    spanAdmission.spans === undefined
      ? undefined
      : requireSpansContent(spanAdmission.spans, content);
  const explicitOld = safeLineNumber(source.oldLine ?? source.oldLineNumber);
  const explicitNew = safeLineNumber(source.newLine ?? source.newLineNumber);
  return {
    id: source.id ?? index,
    kind,
    content,
    ...(oldContent === undefined ? {} : { oldContent }),
    ...(newContent === undefined ? {} : { newContent }),
    ...(kind === "removed" || kind === "context"
      ? { oldLine: explicitOld ?? oldLine }
      : explicitOld === undefined
        ? {}
        : { oldLine: explicitOld }),
    ...(kind === "added" || kind === "context"
      ? { newLine: explicitNew ?? newLine }
      : explicitNew === undefined
        ? {}
        : { newLine: explicitNew }),
    ...(spans === undefined ? {} : { spans }),
  };
}

function normalizePatch(
  source: string,
  intraline: boolean,
  budget: IntralineBudget,
): readonly NormalizedDiffLine[] {
  const bounded = boundedText(source, MAX_DIFF_SOURCE_LENGTH);
  const lines = splitSourceLines(bounded);
  const normalized: NormalizedDiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let inHunk = false;
  let truncated = false;
  for (let index = 0; index < lines.length && normalized.length < MAX_DIFF_LINES - 1; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const hunk = parseHunkHeader(line);
    if (hunk !== null) {
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
      inHunk = true;
      normalized.push({ id: index, kind: "hunk", content: boundedLine(line) });
      continue;
    }
    if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff ")) {
      normalized.push({ id: index, kind: "meta", content: boundedLine(line) });
      continue;
    }
    if (line.startsWith("+")) {
      normalized.push({
        id: index,
        kind: "added",
        content: boundedLine(line.slice(1)),
        newLine,
      });
      newLine += 1;
      continue;
    }
    if (line.startsWith("-")) {
      normalized.push({
        id: index,
        kind: "removed",
        content: boundedLine(line.slice(1)),
        oldLine,
      });
      oldLine += 1;
      continue;
    }
    if (line.startsWith(" ") && inHunk) {
      normalized.push({
        id: index,
        kind: "context",
        content: boundedLine(line.slice(1)),
        oldLine,
        newLine,
      });
      oldLine += 1;
      newLine += 1;
      continue;
    }
    if (line.startsWith("\\")) {
      normalized.push({ id: index, kind: "meta", content: boundedLine(line) });
      continue;
    }
    normalized.push({ id: index, kind: "meta", content: boundedLine(line) });
  }
  if (lines.length > MAX_DIFF_LINES - 1 || bounded.length < source.length) truncated = true;
  if (truncated) normalized.push(truncationRow(normalized.length));
  return withIntralineSpans(normalized, intraline, budget);
}

function compareSources(
  before: DiffSource,
  after: DiffSource,
  intraline: boolean,
  budget: IntralineBudget,
): readonly NormalizedDiffLine[] {
  const oldLines = sourceLines(before);
  const newLines = sourceLines(after);
  const matrix = lcsMatrix(oldLines, newLines);
  const alignmentSimplified = matrix === null;
  const alignment = matrix ?? [];
  const result: NormalizedDiffLine[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldLines.length || newIndex < newLines.length) {
    const oldValue = oldLines[oldIndex];
    const newValue = newLines[newIndex];
    if (oldValue !== undefined && newValue !== undefined && oldValue === newValue) {
      result.push({
        id: result.length,
        kind: "context",
        content: oldValue,
        oldLine: oldIndex + 1,
        newLine: newIndex + 1,
      });
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    const canAdd = newIndex < newLines.length;
    const canRemove = oldIndex < oldLines.length;
    const removeScore = canRemove ? (alignment[oldIndex + 1]?.[newIndex] ?? 0) : -1;
    const addScore = canAdd ? (alignment[oldIndex]?.[newIndex + 1] ?? 0) : -1;
    if (canRemove && (!canAdd || removeScore >= addScore)) {
      result.push({
        id: result.length,
        kind: "removed",
        content: oldValue ?? "",
        oldLine: oldIndex + 1,
      });
      oldIndex += 1;
    } else if (canAdd) {
      result.push({
        id: result.length,
        kind: "added",
        content: newValue ?? "",
        newLine: newIndex + 1,
      });
      newIndex += 1;
    }
    if (result.length >= MAX_DIFF_LINES - 1) break;
  }
  if (
    alignmentSimplified ||
    oldLines.length > MAX_DIFF_COMPARISON_LINES ||
    newLines.length > MAX_DIFF_COMPARISON_LINES
  ) {
    result.push(truncationRow(result.length));
  }
  return withIntralineSpans(result, intraline, budget);
}

const MAX_DIFF_COMPARISON_LINES = 512;
const MAX_DIFF_LCS_CELLS = 1_024;

function lcsMatrix(
  oldLines: readonly string[],
  newLines: readonly string[],
): readonly (readonly number[])[] | null {
  const rows = Math.min(oldLines.length, MAX_DIFF_COMPARISON_LINES);
  const columns = Math.min(newLines.length, MAX_DIFF_COMPARISON_LINES);
  const cells = rows * columns;
  if (cells > MAX_DIFF_LCS_CELLS) return null;
  const matrix: number[][] = Array.from({ length: rows + 1 }, () =>
    Array<number>(columns + 1).fill(0),
  );
  for (let oldIndex = rows - 1; oldIndex >= 0; oldIndex -= 1) {
    const row = matrix[oldIndex];
    const nextRow = matrix[oldIndex + 1];
    if (row === undefined || nextRow === undefined) continue;
    for (let newIndex = columns - 1; newIndex >= 0; newIndex -= 1) {
      row[newIndex] =
        oldLines[oldIndex] === newLines[newIndex]
          ? (nextRow[newIndex + 1] ?? 0) + 1
          : Math.max(nextRow[newIndex] ?? 0, row[newIndex + 1] ?? 0);
    }
  }
  return matrix;
}

function sourceLines(source: DiffSource): readonly string[] {
  if (typeof source === "string")
    return splitSourceLines(boundedText(source, MAX_DIFF_SOURCE_LENGTH));
  const limit = Math.min(source.length, MAX_DIFF_COMPARISON_LINES + 1);
  const rows: string[] = [];
  for (let index = 0; index < limit; index += 1) {
    const value = source[index];
    if (value !== undefined) rows.push(boundedLine(value));
  }
  return rows;
}

function splitSourceLines(source: string): readonly string[] {
  const lines = source.split("\n", MAX_DIFF_LINES + 1);
  if (source.endsWith("\n")) lines.pop();
  return lines.map((line) => boundedLine(line));
}

function parseHunkHeader(
  line: string,
): { readonly oldStart: number; readonly newStart: number } | null {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
  if (match === null) return null;
  const oldStart = safeLineNumber(Number(match[1]));
  const newStart = safeLineNumber(Number(match[2]));
  return oldStart === undefined || newStart === undefined ? null : { oldStart, newStart };
}
