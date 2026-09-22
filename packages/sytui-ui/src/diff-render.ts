import { fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps, scopedView } from "./component-utils.ts";
import { Text, type TextProps } from "./controls.ts";
import {
  View as NativeView,
  type StyleClassName,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { MAX_DIFF_SEMANTIC_PREVIEW_LENGTH, boundedText } from "./diff-validation.ts";
import type {
  DiffSpanKind,
  DiffLineKind,
  DiffWidthMode,
  NormalizedDiffLine,
} from "./diff-model.ts";

interface DiffDisplayRow {
  readonly id: UIKey;
  readonly left?: NormalizedDiffLine;
  readonly right?: NormalizedDiffLine;
}

export type { DiffWidthMode } from "./diff-model.ts";

const DIFF_SPAN_CLASS_NAMES: Readonly<Record<DiffSpanKind, StyleClassName>> = Object.freeze({
  equal: "fg-text",
  added: "bg-success fg-text",
  removed: "bg-danger fg-text",
});

function spanClassName(kind: DiffSpanKind): StyleClassName {
  return DIFF_SPAN_CLASS_NAMES[kind];
}

export function unifiedRows(rows: readonly NormalizedDiffLine[]): readonly DiffDisplayRow[] {
  return Object.freeze(rows.map((row) => ({ id: row.id, left: row })));
}

export function renderDiffRows(
  rows: readonly NormalizedDiffLine[],
  mode: DiffWidthMode,
  showLineNumbers: boolean,
  noColor: boolean,
  selectable: boolean,
  sideBySide: boolean,
  ownerId: UICommonProps["id"],
): readonly UIElement[] {
  const displayRows = sideBySide ? sideBySideRows(rows) : unifiedRows(rows);
  return displayRows.map((row, index) =>
    diffRow(row, mode, showLineNumbers, noColor, selectable, sideBySide, ownerId, index),
  );
}

/** Pair adjacent replacement rows so each changed line has an old and new cell. */
export function sideBySideRows(rows: readonly NormalizedDiffLine[]): readonly DiffDisplayRow[] {
  const result: DiffDisplayRow[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined) continue;
    const next = rows[index + 1];
    if (row.oldContent !== undefined || row.newContent !== undefined) {
      result.push({
        id: row.id,
        left:
          row.oldContent === undefined ? undefined : sideContentRow(row, "removed", row.oldContent),
        right:
          row.newContent === undefined ? undefined : sideContentRow(row, "added", row.newContent),
      });
      continue;
    }
    if (row.kind === "removed" && next?.kind === "added") {
      result.push({ id: row.id, left: row, right: next });
      index += 1;
      continue;
    }
    if (row.kind === "added" && next?.kind === "removed") {
      result.push({ id: next.id, left: next, right: row });
      index += 1;
      continue;
    }
    if (row.kind === "context") result.push({ id: row.id, left: row, right: row });
    else if (row.kind === "removed") result.push({ id: row.id, left: row });
    else result.push({ id: row.id, right: row });
  }
  return Object.freeze(result);
}

function sideContentRow(
  row: NormalizedDiffLine,
  kind: "added" | "removed",
  content: string,
): NormalizedDiffLine {
  return {
    id: row.id,
    kind,
    content,
    ...(row.oldLine === undefined ? {} : { oldLine: row.oldLine }),
    ...(row.newLine === undefined ? {} : { newLine: row.newLine }),
  };
}

function sideBySidePrefix(
  row: NormalizedDiffLine,
  mode: DiffWidthMode,
  showLineNumbers: boolean,
  side: "old" | "new",
): string {
  if (!showLineNumbers || mode === "minimal") return rowMarker(row.kind);
  const line = side === "old" ? row.oldLine : row.newLine;
  if (mode === "compact") return `${formatLineNumber(line, 3)} ${rowMarker(row.kind)}`;
  return `${formatLineNumber(line, mode === "standard" ? 4 : 5)} ${rowMarker(row.kind)} `;
}

export function diffRow(
  row: DiffDisplayRow,
  mode: DiffWidthMode,
  showLineNumbers: boolean,
  noColor: boolean,
  selectable: boolean,
  sideBySide: boolean,
  ownerId: UICommonProps["id"],
  index: number,
): UIElement {
  const left = row.left;
  const right = row.right;
  const children = sideBySide
    ? [
        left === undefined
          ? emptyDiffSideCell("old")
          : diffSideCell(left, mode, showLineNumbers, noColor, selectable, "old"),
        right === undefined
          ? emptyDiffSideCell("new")
          : diffSideCell(right, mode, showLineNumbers, noColor, selectable, "new"),
      ]
    : diffLineChildren(left ?? right, mode, showLineNumbers, noColor, selectable);
  const label = displayRowLabel(row);
  const value = [left?.content, right !== left ? right?.content : undefined]
    .filter((content): content is string => content !== undefined)
    .join(" | ");
  return scopedView(
    cleanProps({
      children,
      label,
      style: mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
      semantics: {
        role: "listitem",
        name: label,
        value: boundedText(value, MAX_DIFF_SEMANTIC_PREVIEW_LENGTH),
      },
    }),
    ownerId,
    "diff-row",
    row.id,
    index,
  );
}

function diffLineChildren(
  row: NormalizedDiffLine | undefined,
  mode: DiffWidthMode,
  showLineNumbers: boolean,
  noColor: boolean,
  selectable: boolean,
): readonly UIElement[] {
  if (row === undefined) return [];
  const tone = noColor ? "default" : rowTone(row.kind);
  if (row.spans === undefined) {
    return [
      Text({
        text: formatRow(row, mode, showLineNumbers),
        selectable,
        ...(tone === undefined ? {} : { tone }),
      }),
    ];
  }
  return [
    Text({
      text: formatRowPrefix(row, mode, showLineNumbers),
      selectable: false,
      ...(tone === undefined ? {} : { tone }),
    }),
    ...row.spans.map((span) =>
      Text({
        text: span.text,
        selectable,
        ...(noColor ? {} : { className: spanClassName(span.kind) }),
      }),
    ),
  ];
}

function diffSideCell(
  row: NormalizedDiffLine,
  mode: DiffWidthMode,
  showLineNumbers: boolean,
  noColor: boolean,
  selectable: boolean,
  side: "old" | "new",
): UIElement {
  const tone = noColor ? "default" : rowTone(row.kind);
  const prefix = sideBySidePrefix(row, mode, showLineNumbers, side);
  const children =
    row.spans === undefined
      ? [
          Text({
            text: `${prefix}${row.content}`,
            selectable,
            ...(tone === undefined ? {} : { tone }),
          }),
        ]
      : [
          Text({
            text: prefix,
            selectable: false,
            ...(tone === undefined ? {} : { tone }),
          }),
          ...row.spans.map((span) =>
            Text({
              text: span.text,
              selectable,
              ...(noColor ? {} : { className: spanClassName(span.kind) }),
            }),
          ),
        ];
  return NativeView({
    children,
    label: `${side} ${row.kind} line`,
    style: mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
    semantics: {
      role: "region",
      name: `${side} ${row.kind} line`,
      value: boundedText(row.content, MAX_DIFF_SEMANTIC_PREVIEW_LENGTH),
    },
  });
}

function emptyDiffSideCell(side: "old" | "new"): UIElement {
  return NativeView({
    children: Text({ text: "", selectable: false }),
    label: `${side} empty line`,
    style: mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
    semantics: { role: "region", name: `${side} empty line`, value: "" },
  });
}

function displayRowLabel(row: DiffDisplayRow): string {
  if (row.left !== undefined && row.right !== undefined && row.left !== row.right) {
    if (row.left.kind === "removed" && row.right.kind === "added") return "changed lines";
    return `${row.left.kind} and ${row.right.kind} lines`;
  }
  return `${(row.left ?? row.right)?.kind ?? "context"} line`;
}

function formatRow(row: NormalizedDiffLine, mode: DiffWidthMode, showLineNumbers: boolean): string {
  return `${formatRowPrefix(row, mode, showLineNumbers)}${row.content}`;
}

function formatRowPrefix(
  row: NormalizedDiffLine,
  mode: DiffWidthMode,
  showLineNumbers: boolean,
): string {
  const marker = rowMarker(row.kind);
  if (!showLineNumbers || mode === "minimal") return marker;
  if (mode === "compact") {
    const line = row.kind === "removed" ? row.oldLine : (row.newLine ?? row.oldLine);
    return `${formatLineNumber(line, 3)} ${marker}`;
  }
  if (mode === "standard") {
    return `${formatLineNumber(row.oldLine, 4)} ${formatLineNumber(row.newLine, 4)} ${marker}`;
  }
  return `${formatLineNumber(row.oldLine, 5)} ${formatLineNumber(row.newLine, 5)} ${marker} `;
}

function formatLineNumber(value: number | undefined, width: number): string {
  return value === undefined ? " ".repeat(width) : String(value).padStart(width, " ");
}

function rowMarker(kind: DiffLineKind): string {
  return DIFF_ROW_MARKERS[kind];
}

const DIFF_ROW_MARKERS: Readonly<Record<DiffLineKind, string>> = Object.freeze({
  added: "+",
  removed: "-",
  hunk: "@",
  meta: "!",
  context: " ",
});

function rowTone(kind: DiffLineKind): TextProps["tone"] {
  return DIFF_ROW_TONES[kind];
}

const DIFF_ROW_TONES: Readonly<Record<DiffLineKind, TextProps["tone"]>> = Object.freeze({
  added: "success",
  removed: "danger",
  hunk: "accent",
  meta: "muted",
  context: "default",
});
