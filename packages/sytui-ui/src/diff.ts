import type { CatalogueComponent } from "./component-types.ts";
import {
  View as NativeView,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { disableBindings, fraction, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { actionBindings, cleanProps, selectionNavigationBindings } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import {
  boundedSpansText,
  boundedLine,
  DIFF_SPANS_TRUNCATION_MARKER,
  MAX_DIFF_LINE_LENGTH,
  requireSpansContent,
  spansText,
} from "./diff-spans.ts";
import {
  admitExplicitSpans,
  createIntralineBudget,
  withIntralineSpans,
  type IntralineBudget,
} from "./diff-intraline.ts";
import { renderDiffRows, type DiffWidthMode } from "./diff-render.ts";

export const DEFAULT_DIFF_MAX_LINES = 512;
export const MAX_DIFF_LINES = 8_192;
export const MAX_DIFF_MATERIALIZED = 2_048;
export const MAX_DIFF_SOURCE_LENGTH = 4 * 1024 * 1024;
export const MAX_DIFF_LABEL_LENGTH = 4_096;
export const MAX_DIFF_SEMANTIC_PREVIEW_LENGTH = 4_096;
export { MAX_DIFF_INTRA_LINE_GRAPHEMES, MAX_DIFF_INTRA_LINE_WORK } from "./diff-intraline.ts";
export { MAX_DIFF_LINE_LENGTH, MAX_DIFF_SPANS_PER_LINE } from "./diff-spans.ts";

export type DiffLineKind = "added" | "removed" | "context" | "hunk" | "meta";

export type DiffSpanKind = "added" | "removed" | "equal";

/** A grapheme-safe changed or unchanged segment within one diff row. */
export interface DiffSpan {
  readonly kind: DiffSpanKind;
  readonly text: string;
}

/** A line in an already-normalized unified diff. */
export interface DiffLine {
  readonly id?: UIKey;
  readonly kind?: DiffLineKind;
  /** Alias accepted for callers that use patch terminology. */
  readonly type?: DiffLineKind;
  readonly content?: string;
  /** Alias accepted for callers that already model text rows. */
  readonly text?: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly oldLineNumber?: number;
  readonly newLineNumber?: number;
  /** Optional side-by-side replacement text for a single display row. */
  readonly oldContent?: string;
  readonly newContent?: string;
  /** Optional renderer-neutral intraline segments covering `content`. */
  readonly spans?: readonly DiffSpan[];
}

export type DiffLineInput = DiffLine | string;
export type DiffSource = string | readonly string[];

export interface DiffProps extends UICommonProps {
  /** Structured rows take precedence over source/before/after inputs. */
  readonly lines?: readonly DiffLineInput[];
  /** A complete unified patch, including optional file headers and hunks. */
  readonly source?: string;
  /** Alias for source, useful when the value came from a patch loader. */
  readonly patch?: string;
  /** OpenTUI-compatible alias for a complete unified patch string. */
  readonly diff?: string;
  /** Original and updated text used to produce a bounded unified diff. */
  readonly before?: DiffSource;
  readonly after?: DiffSource;
  readonly old?: DiffSource;
  readonly new?: DiffSource;
  readonly oldText?: string;
  readonly newText?: string;
  readonly oldLines?: readonly string[];
  readonly newLines?: readonly string[];
  readonly label?: string;
  /** Terminal width used to choose the line-number and content layout. */
  readonly columns?: number;
  /** Display changes in one stream or paired old/new columns. */
  readonly mode?: "unified" | "split" | "side-by-side";
  /** Boolean alias for callers that expose a simple layout toggle. */
  readonly sideBySide?: boolean;
  /** Alias for mode; `split` matches the OpenTUI diff vocabulary. */
  readonly view?: "unified" | "split" | "side-by-side";
  /** Maximum physical rows projected into the UI tree. */
  readonly maxLines?: number;
  /** Alias for callers that use the same budget as log/transcript surfaces. */
  readonly maxMaterialized?: number;
  /** First logical row admitted into the bounded visible window. */
  readonly offsetRow?: number;
  readonly showLineNumbers?: boolean;
  /** Keep source text selectable through the native text path. */
  readonly selectable?: boolean;
  /** Command used by the standard keyboard/pointer focus action. */
  readonly focusCommandId?: string;
  /** Command used by the standard keyboard/pointer copy action. */
  readonly copyCommandId?: string;
  /** Expose previous/next hunk routes when the source contains hunks. */
  readonly hunkNavigation?: boolean;
  readonly previousHunkCommandId?: string;
  readonly nextHunkCommandId?: string;
  /** Omits paint hints while retaining the textual +/- markers. */
  readonly noColor?: boolean;
  /** Compute bounded grapheme-safe spans for adjacent removed/added rows. */
  readonly intraline?: boolean;
  readonly emptyLabel?: string;
}

export interface NormalizedDiffLine {
  readonly id: UIKey;
  readonly kind: DiffLineKind;
  readonly content: string;
  readonly oldContent?: string;
  readonly newContent?: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly spans?: readonly DiffSpan[];
}

interface DiffCounts {
  readonly added: number;
  readonly removed: number;
  readonly context: number;
}

/**
 * Render a bounded unified diff. The component accepts structured rows,
 * patches, or before/after text while keeping all parsing and materialization
 * work inside explicit limits.
 */
export const Diff: CatalogueComponent<DiffProps> = (props: DiffProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Diff(resolvedProps));
  }
  return renderDiff({ ...props, columns: boundedColumns(props.columns) });
};

interface PreparedDiff {
  readonly bindings: readonly UIActionBinding[];
  readonly children: UICommonProps["children"];
  readonly disabled: boolean;
  readonly emptyLabel: string;
  readonly label: string;
  readonly rowChildren: readonly UIElement[];
  readonly rest: Omit<UICommonProps, "children" | "bindings"> & Readonly<Record<string, unknown>>;
  readonly summary: string;
}

function renderDiff(props: DiffProps & { readonly columns: number }): UIElement {
  const model = prepareDiff(props);
  const content =
    model.rowChildren.length === 0
      ? [
          Text({
            text: model.emptyLabel,
            tone: "muted",
            semantics: { role: "status", name: model.label, value: model.emptyLabel },
          }),
        ]
      : model.rowChildren;
  return NativeView(
    cleanProps({
      ...model.rest,
      children: model.children === undefined ? content : [...content, model.children],
      label: model.label,
      bindings: model.bindings,
      style: mergeInteraction(
        mergeLayout(model.rest.style, {
          direction: "column",
          width: fraction(1),
          overflow: model.rest.style?.layout?.overflow ?? "scroll",
        }),
        { disabled: model.disabled, focusable: model.rest.style?.interaction?.focusable ?? true },
      ),
      semantics: {
        ...model.rest.semantics,
        role: "list",
        name: model.rest.semantics?.name ?? model.label,
        value: model.rest.semantics?.value ?? model.summary,
      },
    }),
  );
}

function prepareDiff(props: DiffProps & { readonly columns: number }): PreparedDiff {
  const {
    children,
    lines,
    source,
    patch,
    diff,
    before,
    after,
    old,
    new: updated,
    oldText,
    newText,
    oldLines,
    newLines,
    label: sourceLabel = "diff",
    columns,
    mode,
    sideBySide,
    view,
    maxLines,
    maxMaterialized,
    offsetRow = 0,
    showLineNumbers = true,
    selectable = true,
    focusCommandId = "diff.focus",
    copyCommandId = "diff.copy",
    hunkNavigation = true,
    previousHunkCommandId = "diff.previous-hunk",
    nextHunkCommandId = "diff.next-hunk",
    noColor = false,
    intraline = true,
    emptyLabel = "no changes",
    bindings: sourceBindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_DIFF_LABEL_LENGTH, "diff");
  const input = resolveDiffInput(
    lines,
    source ?? patch ?? diff,
    before ?? old ?? oldText ?? oldLines,
    after ?? updated ?? newText ?? newLines,
  );
  const logicalRows = normalizeRows(input, intraline);
  const limit = boundedMaterialized(maxLines ?? maxMaterialized);
  const visibleRows = materializeRows(logicalRows, limit, offsetRow);
  const width = widthMode(boundedColumns(columns));
  const counts = countRows(logicalRows);
  const displayMode = resolveDisplayMode(view, mode, sideBySide);
  const rowChildren = renderDiffRows(
    visibleRows,
    width,
    showLineNumbers,
    noColor,
    selectable,
    displayMode === "side-by-side",
    rest.id,
  );
  const summary = diffSummary(counts, logicalRows.length);
  const disabled =
    rest.style?.interaction?.disabled === true || rest.semantics?.state?.disabled === true;
  return {
    bindings: diffBindings(
      sourceBindings,
      disabled,
      label,
      focusCommandId,
      copyCommandId,
      hunkNavigation,
      previousHunkCommandId,
      nextHunkCommandId,
      logicalRows.some((row) => row.kind === "hunk"),
    ),
    children,
    disabled,
    emptyLabel: boundedText(emptyLabel, MAX_DIFF_LINE_LENGTH, "no changes"),
    label,
    rowChildren,
    rest,
    summary,
  };
}

function resolveDiffInput(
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

interface DiffInput {
  readonly rows?: readonly DiffLineInput[];
  readonly source?: string;
  readonly before?: DiffSource;
  readonly after?: DiffSource;
}

function resolveInput(input: DiffInput): DiffInput {
  if (input.rows !== undefined) return input;
  if (input.source !== undefined) return { source: input.source };
  if (input.before !== undefined || input.after !== undefined) {
    return { before: input.before ?? "", after: input.after ?? "" };
  }
  return {};
}

function normalizeRows(input: DiffInput, intraline: boolean): readonly NormalizedDiffLine[] {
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

function materializeRows(
  rows: readonly NormalizedDiffLine[],
  limit: number,
  offset: number,
): readonly NormalizedDiffLine[] {
  const start = boundedOffset(offset);
  if (rows.length <= limit && start === 0) return rows;
  const visibleStart = Math.min(start, Math.max(0, rows.length - 1));
  if (limit === 1) return Object.freeze([rows[visibleStart] ?? truncationRow("empty")]);
  let prefix = visibleStart > 0 ? 1 : 0;
  let suffix = visibleStart + 1 < rows.length ? 1 : 0;
  if (prefix + suffix >= limit) suffix = 0;
  if (prefix + suffix >= limit) prefix = 0;
  const contentLimit = Math.max(1, limit - prefix - suffix);
  const visible = rows.slice(visibleStart, visibleStart + contentLimit);
  return Object.freeze([
    ...(prefix === 0 ? [] : [truncationRow(syntheticRowId("before", visibleStart), visibleStart)]),
    ...visible,
    ...(suffix === 0
      ? []
      : [
          truncationRow(
            syntheticRowId("after", visibleStart + visible.length),
            rows.length - visibleStart - visible.length,
          ),
        ]),
  ]);
}

function widthMode(columns: number): DiffWidthMode {
  return columns < 32 ? "minimal" : columns < 64 ? "compact" : columns < 96 ? "standard" : "wide";
}

function resolveDisplayMode(
  view: DiffProps["view"],
  mode: DiffProps["mode"],
  sideBySide: boolean | undefined,
): "unified" | "side-by-side" {
  return sideBySide === true || view === "split" || mode === "split"
    ? "side-by-side"
    : view === "side-by-side" || mode === "side-by-side"
      ? "side-by-side"
      : "unified";
}

function countRows(rows: readonly NormalizedDiffLine[]): DiffCounts {
  let added = 0;
  let removed = 0;
  let context = 0;
  for (const row of rows) {
    if (row.oldContent !== undefined || row.newContent !== undefined) {
      if (row.oldContent !== undefined) removed += 1;
      if (row.newContent !== undefined) added += 1;
    } else if (row.kind === "added") added += 1;
    else if (row.kind === "removed") removed += 1;
    else if (row.kind === "context") context += 1;
  }
  return { added, removed, context };
}

function diffSummary(counts: DiffCounts, total: number): string {
  return `${String(counts.added)} additions, ${String(counts.removed)} deletions, ${String(total)} lines`;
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

function safeLineNumber(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function boundedMaterialized(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_DIFF_MAX_LINES;
  return Math.max(1, Math.min(MAX_DIFF_MATERIALIZED, value));
}

function boundedOffset(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) return 0;
  return Math.min(value, MAX_DIFF_LINES - 1);
}

export function boundedText(value: string, maximum: number, fallback?: string): string {
  const source = fallback !== undefined && value.trim().length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const result = source.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function truncationRow(id: UIKey, remaining = 0): NormalizedDiffLine {
  const suffix = remaining > 0 ? ` (${String(remaining)} more)` : "";
  return { id, kind: "meta", content: `... diff truncated${suffix}` };
}

function syntheticRowId(kind: "before" | "after", offset: number): string {
  return `__sytui_diff_truncation__:${kind}:${String(offset)}`;
}

function copyBinding(
  commandId: string,
  label: string,
  disabled: boolean,
): readonly UIActionBinding[] {
  return [
    Object.freeze({
      commandId,
      title: `copy ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+C"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ];
}

function diffBindings(
  source: readonly UIActionBinding[] | undefined,
  disabled: boolean,
  label: string,
  focusCommandId: string,
  copyCommandId: string,
  hunkNavigation: boolean,
  previousHunkCommandId: string,
  nextHunkCommandId: string,
  hasHunks: boolean,
): readonly UIActionBinding[] {
  const defaults = [
    ...actionBindings(focusCommandId, `focus ${label}`, disabled, ["Enter"]),
    ...copyBinding(copyCommandId, label, disabled),
    ...selectionNavigationBindings(label, disabled),
    ...(hunkNavigation && hasHunks
      ? [
          ...actionBindings(previousHunkCommandId, `previous hunk ${label}`, disabled, ["["]),
          ...actionBindings(nextHunkCommandId, `next hunk ${label}`, disabled, ["]"]),
        ]
      : []),
  ];
  return mergeDiffBindings(disabled ? disableBindings(source) : source, defaults);
}

function mergeDiffBindings(
  source: readonly UIActionBinding[] | undefined,
  defaults: readonly UIActionBinding[],
): readonly UIActionBinding[] {
  const bindings = [...(source ?? [])];
  for (const binding of defaults) {
    if (!bindings.some((candidate) => candidate.commandId === binding.commandId)) {
      bindings.push(binding);
    }
  }
  return Object.freeze(bindings);
}

function normalizeKind(value: DiffLineKind | undefined): DiffLineKind {
  return value !== undefined && DIFF_LINE_KINDS.has(value) ? value : "context";
}

const DIFF_LINE_KINDS: ReadonlySet<DiffLineKind> = new Set<DiffLineKind>([
  "added",
  "removed",
  "context",
  "hunk",
  "meta",
]);
