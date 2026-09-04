import type { CatalogueComponent } from "./component-types.ts";
import { VirtualList, type VirtualListDataSource } from "@sytui/core";
import type { SelectionController } from "@sytui/controllers";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import { disableBindings, fraction, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { boundedComponentId, cleanProps, scopedView } from "./component-utils.ts";
import { Text, type TextProps } from "./controls.ts";
import { EmptyState, FailureState, LoadingState } from "./states.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import type {
  LogViewerController,
  LogViewerFilter,
  LogViewerSelection,
} from "./log-viewer-model.ts";
import { withResponsiveColumns } from "./responsive.ts";

export { LogViewerController, MAX_LOG_VIEWER_RETENTION } from "./log-viewer-model.ts";
export type {
  LogViewerControllerOptions,
  LogViewerFilter,
  LogViewerSelection,
  LogViewerSnapshot,
} from "./log-viewer-model.ts";

export const DEFAULT_LOG_VIEWER_MATERIALIZED = 128;
export const MAX_LOG_VIEWER_ENTRIES = 8_192;
export const MAX_LOG_VIEWER_MATERIALIZED = 2_048;
export const MAX_LOG_VIEWER_LINE_LENGTH = 16_384;
export const MAX_LOG_VIEWER_LABEL_LENGTH = 4_096;
export const MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH = 4_096;
export const MAX_LOG_VIEWER_SEARCH_LENGTH = 512;
export const LOG_VIEWER_TRUNCATION_MARKER = "log: older entries omitted";
export const LOG_VIEWER_CONTENT_TRUNCATION_MARKER = "log: entry content truncated";
export const LOG_VIEWER_SEARCH_TRUNCATION_MARKER = "log: search query truncated";
/** Keep a log scene within the same admission bound as VirtualizedList rows. */
const MAX_RENDERED_LOG_LINES = 512;

export type LogViewerLevel = "debug" | "info" | "warn" | "error";
export type LogViewerStream = "stdout" | "stderr";

/** A single log record; message, text, and content are accepted aliases. */
export interface LogViewerEntry {
  readonly id?: UIKey;
  readonly message?: string;
  readonly text?: string;
  readonly content?: string;
  readonly timestamp?: string;
  readonly level?: LogViewerLevel;
  readonly stream?: LogViewerStream;
}

export type LogViewerStatus = "error" | "loading" | "ready";

export interface LogViewerProps extends UICommonProps {
  readonly entries?: readonly LogViewerEntry[];
  /** Convenience input for callers that already have plain lines. */
  readonly lines?: readonly string[];
  readonly label?: string;
  /** Maximum physical rows projected into the UI tree. */
  readonly maxMaterialized?: number;
  readonly offset?: number;
  readonly followTail?: boolean;
  /** Retained append/replace stream state; the plain array remains supported. */
  readonly controller?: LogViewerController;
  /** Stop following new records while retaining them for a later resume. */
  readonly paused?: boolean;
  /** Caller-owned record predicate, applied before text search. */
  readonly filter?: LogViewerFilter;
  readonly selection?: LogViewerSelection | SelectionController;
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
  readonly selectionAnchorId?: UIKey | null;
  /** Keep rendered log text in the native terminal selection path. */
  readonly selectable?: boolean;
  /** Bounded substring filter applied before the materialized window. */
  readonly search?: string;
  /** Alias for callers that name the filter query explicitly. */
  readonly query?: string;
  /** Defaults to case-insensitive matching for terminal-friendly search. */
  readonly caseSensitive?: boolean;
  /** Terminal width used to select the metadata-rich or compact row shape. */
  readonly columns?: number;
  readonly status?: LogViewerStatus;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  /** Keep textual level cues when colour output is unavailable. */
  readonly noColor?: boolean;
  /** Adds keyboard and wheel routes for a caller-controlled scroll offset. */
  readonly navigation?: boolean;
}

/** A bounded semantic log that keeps metadata readable at wide widths. */
export const LogViewer: CatalogueComponent<LogViewerProps> = (props: LogViewerProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => LogViewer(resolvedProps));
  }
  return renderLogViewer({ ...props, columns: props.columns });
};

function renderLogViewer(props: LogViewerProps & { readonly columns: number }): UIElement {
  const {
    children,
    controller,
    entries,
    lines,
    label: sourceLabel = "log",
    maxMaterialized = DEFAULT_LOG_VIEWER_MATERIALIZED,
    offset = 0,
    followTail: requestedFollowTail,
    paused: requestedPaused,
    filter,
    selection,
    activeId,
    focusedId,
    selectedId,
    selectedIds,
    selectionAnchorId,
    selectable = true,
    search,
    query,
    caseSensitive = false,
    columns,
    status: requestedStatus,
    emptyLabel = "no log entries",
    loadingLabel = "loading log...",
    errorLabel = "log unavailable",
    noColor = false,
    navigation = true,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_LOG_VIEWER_LABEL_LENGTH, "log");
  const limit = boundedRenderCount(maxMaterialized);
  const prepared = prepareLogWindow({
    controller,
    entries,
    lines,
    filter,
    search,
    query,
    caseSensitive,
    offset,
    requestedFollowTail,
    requestedPaused,
    limit,
  });
  const { bounded, flattened, physicalLines, overflowed, paused, followTail, window } = prepared;
  const searchSpec = prepared.search;
  const status = resolveStatus(requestedStatus, physicalLines.length);
  const empty = boundedText(
    emptyLabel,
    MAX_LOG_VIEWER_LINE_LENGTH,
    searchSpec.value.length === 0 ? "no log entries" : "no matching log entries",
  );
  const loading = boundedText(loadingLabel, MAX_LOG_VIEWER_LINE_LENGTH, "loading log...");
  const failure = boundedText(errorLabel, MAX_LOG_VIEWER_LINE_LENGTH, "log unavailable");
  const stateChild = logState(status, physicalLines.length, empty, loading, failure);
  const mode = responsiveMode(boundedColumns(columns));
  const resolvedSelection = resolveLogSelection(selection, {
    activeId,
    focusedId,
    selectedId,
    selectedIds,
    selectionAnchorId,
  });
  const rowChildren = window.map((line, index) =>
    logRow(line, mode, rest.id, index, resolvedSelection, selectable, noColor),
  );
  const receipt = overflowed ? truncationReceipt(bounded.omitted) : undefined;
  const unavailable = isLogUnavailable(
    physicalLines.length,
    status,
    rest.style?.interaction?.disabled === true,
  );
  const routedBindings = unavailable ? disableBindings(bindings) : bindings;
  const content = logContent(stateChild, receipt, rowChildren);
  const logicalCount = bounded.logicalCount;
  const semanticCount =
    searchSpec.value.length === 0 ? String(logicalCount) : String(flattened.matchedCount);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? content : [...content, children],
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          width: fraction(1),
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        { disabled: unavailable, focusable: navigation && !unavailable },
      ),
      bindings: logBindings(navigation, label, unavailable, routedBindings),
      semantics: logSemantics(
        rest.semantics,
        label,
        logicalCount,
        semanticCount,
        status,
        followTail && !paused,
        paused,
        overflowed,
        searchSpec,
        unavailable,
      ),
    }),
  );
}

/** Short name used by product direction while retaining the existing export. */
export const LogView = LogViewer;

interface PhysicalLogLine {
  readonly id: UIKey;
  readonly recordId: UIKey;
  readonly text: string;
  readonly timestamp?: string;
  readonly level?: LogViewerLevel;
  readonly stream?: LogViewerStream;
}

interface BoundedRecords {
  readonly logicalCount: number;
  readonly omitted: number;
  readonly start: number;
  readonly records: readonly LogViewerEntry[];
}

interface FlattenedRecords {
  readonly lines: readonly PhysicalLogLine[];
  readonly omitted: boolean;
  readonly matchedCount: number;
}

interface LogSearchSpec {
  readonly value: string;
  readonly folded: string;
  readonly caseSensitive: boolean;
  readonly truncated: boolean;
}

interface PreparedLogWindow {
  readonly bounded: BoundedRecords;
  readonly flattened: FlattenedRecords;
  readonly physicalLines: readonly PhysicalLogLine[];
  readonly overflowed: boolean;
  readonly paused: boolean;
  readonly followTail: boolean;
  readonly search: LogSearchSpec;
  readonly window: readonly PhysicalLogLine[];
}

function prepareLogWindow(options: {
  readonly controller: LogViewerController | undefined;
  readonly entries: readonly LogViewerEntry[] | undefined;
  readonly lines: readonly string[] | undefined;
  readonly filter: LogViewerFilter | undefined;
  readonly search: string | undefined;
  readonly query: string | undefined;
  readonly caseSensitive: boolean;
  readonly offset: number;
  readonly requestedFollowTail: boolean | undefined;
  readonly requestedPaused: boolean | undefined;
  readonly limit: number;
}): PreparedLogWindow {
  const sourceEntries = options.controller?.snapshot.entries ?? options.entries;
  const bounded = boundedRecords(sourceEntries, options.lines);
  const search = normalizeSearch(options.search ?? options.query, options.caseSensitive);
  const flattened = flattenRecords(bounded.records, search, bounded.start, options.filter);
  const physicalLines = flattened.lines;
  const overflowed = bounded.omitted > 0 || flattened.omitted;
  const paused = options.requestedPaused ?? options.controller?.snapshot.paused ?? false;
  const followTail = options.requestedFollowTail ?? options.controller?.snapshot.followTail ?? true;
  const anchorId =
    options.controller === undefined
      ? undefined
      : paused || !followTail
        ? options.controller.anchorAt(options.limit, options.offset)
        : options.controller.anchorId;
  const window = materializeWithVirtualList(
    physicalLines,
    overflowed ? Math.max(0, options.limit - 1) : options.limit,
    options.offset,
    followTail && !paused,
    anchorId,
  );
  return { bounded, flattened, physicalLines, overflowed, paused, followTail, search, window };
}

function logRow(
  line: PhysicalLogLine,
  mode: "wide" | "narrow",
  ownerId: UICommonProps["id"],
  index: number,
  selection: LogViewerSelection | undefined,
  selectable: boolean,
  noColor: boolean,
): UIElement {
  const text = formatLogLine(line, mode, noColor);
  const label = boundedText(line.text, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, "log entry");
  const selected = isLogSelected(line, selection);
  const focused =
    selection?.focusedId !== undefined &&
    (String(selection.focusedId) === String(line.id) ||
      String(selection.focusedId) === String(line.recordId));
  const active =
    selection?.activeId !== undefined &&
    (String(selection.activeId) === String(line.id) ||
      String(selection.activeId) === String(line.recordId));
  const anchor =
    selection?.selectionAnchorId !== undefined &&
    (String(selection.selectionAnchorId) === String(line.id) ||
      String(selection.selectionAnchorId) === String(line.recordId));
  const textProps: TextProps = {
    text,
    selectable,
    tone: noColor ? "default" : levelTone(line.level),
  };
  return scopedView(
    {
      children: Text(textProps),
      label,
      style: mergeInteraction(
        mergeLayout(undefined, {
          direction: "row",
          width: fraction(1),
          overflow: "clip",
        }),
        { disabled: false, focusable: focused },
      ),
      semantics: {
        role: "listitem",
        name: label,
        value: boundedText(line.text, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, "log entry"),
        state: { disabled: false, selected },
        ...(active || anchor
          ? { description: active ? "active log entry" : "selection anchor" }
          : {}),
      },
    },
    ownerId,
    "log-entry",
    line.id,
    index,
  );
}

function truncationReceipt(omitted: number): UIElement {
  const text =
    omitted > 0
      ? `${LOG_VIEWER_TRUNCATION_MARKER} (${String(omitted)})`
      : LOG_VIEWER_TRUNCATION_MARKER;
  return Text({
    text,
    tone: "muted",
    semantics: {
      role: "status",
      name: "log truncation",
      value: text,
      live: "polite",
    },
  });
}

function logState(
  status: LogViewerStatus,
  lineCount: number,
  empty: string,
  loading: string,
  failure: string,
): UIElement | undefined {
  if (status === "loading") return LoadingState({ message: loading });
  if (status === "error") return FailureState({ message: failure });
  return lineCount === 0 ? EmptyState({ message: empty }) : undefined;
}

function logContent(
  state: UIElement | undefined,
  receipt: UIElement | undefined,
  rows: readonly UIElement[],
): readonly UIElement[] {
  if (state !== undefined) return [state];
  if (receipt === undefined) return rows;
  return [receipt, ...rows];
}

function formatWideLine(line: PhysicalLogLine): string {
  const timestamp = line.timestamp === undefined ? "" : `[${line.timestamp}] `;
  const stream = line.stream === undefined ? "" : `[${line.stream}] `;
  const level = line.level === undefined ? "" : `${line.level.toUpperCase()} `;
  return `${timestamp}${stream}${level}${line.text}`;
}

function formatLogLine(line: PhysicalLogLine, mode: "wide" | "narrow", noColor: boolean): string {
  if (mode === "wide") return formatWideLine(line);
  if (!noColor) return line.text;
  const cue = line.stream ?? line.level;
  return cue === undefined ? line.text : `[${cue}] ${line.text}`;
}

function levelTone(level: LogViewerLevel | undefined): TextProps["tone"] {
  switch (level) {
    case "debug":
      return "muted";
    case "warn":
      return "accent";
    case "error":
      return "danger";
    case "info":
    case undefined:
      return "default";
  }
}

function boundedRecords(
  entries: readonly LogViewerEntry[] | undefined,
  lines: readonly string[] | undefined,
): BoundedRecords {
  if (entries !== undefined) {
    const start = Math.max(0, entries.length - MAX_LOG_VIEWER_ENTRIES);
    return {
      logicalCount: entries.length,
      omitted: entries.length - (entries.length - start),
      start,
      records: entries.slice(start),
    };
  }
  const source = lines ?? [];
  const start = Math.max(0, source.length - MAX_LOG_VIEWER_ENTRIES);
  return {
    logicalCount: source.length,
    omitted: source.length - (source.length - start),
    start,
    records: source.slice(start).map((line, index) => ({ id: start + index, text: line })),
  };
}

function flattenRecords(
  records: readonly LogViewerEntry[],
  search: LogSearchSpec,
  sourceOffset = 0,
  filter: LogViewerFilter | undefined,
): FlattenedRecords {
  const flattened: PhysicalLogLine[] = [];
  let omitted = false;
  let matchedCount = 0;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) continue;
    if (filter !== undefined && !filter(record)) continue;
    const text = recordText(record);
    const lineWindow = splitLines(text);
    const lines = lineWindow.lines;
    omitted ||= lineWindow.truncated;
    const recordId = boundedComponentId(String(record.id ?? sourceOffset + index));
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      if (line === undefined) continue;
      if (!matchesSearch(line, search, record)) continue;
      matchedCount += 1;
      flattened.push({
        id: boundedComponentId(`${recordId}:${String(lineIndex)}`),
        recordId: record.id ?? sourceOffset + index,
        text: line,
        ...(record.timestamp === undefined
          ? {}
          : { timestamp: boundedText(record.timestamp, 128, "") }),
        ...(record.level === undefined ? {} : { level: record.level }),
        ...(record.stream === undefined ? {} : { stream: record.stream }),
      });
      if (flattened.length >= MAX_LOG_VIEWER_ENTRIES) {
        omitted ||= index < records.length - 1 || lineIndex < lines.length - 1;
        return { lines: flattened, omitted, matchedCount };
      }
    }
  }
  return { lines: flattened, omitted, matchedCount };
}

function normalizeSearch(value: string | undefined, caseSensitive: boolean): LogSearchSpec {
  const bounded = boundedText(value, MAX_LOG_VIEWER_SEARCH_LENGTH, "");
  return {
    value: bounded,
    folded: caseSensitive ? bounded : bounded.toLowerCase(),
    caseSensitive,
    truncated: value !== undefined && bounded.length < value.length,
  };
}

function matchesSearch(value: string, search: LogSearchSpec, record?: LogViewerEntry): boolean {
  if (search.value.length === 0) return true;
  const metadata =
    record === undefined
      ? value
      : `${value} ${record.timestamp ?? ""} ${record.level ?? ""} ${record.stream ?? ""}`;
  return (search.caseSensitive ? metadata : metadata.toLowerCase()).includes(search.folded);
}

function recordText(record: LogViewerEntry): string {
  const source = record.message ?? record.text ?? record.content ?? "";
  const value = boundedText(source, MAX_LOG_VIEWER_LINE_LENGTH, "");
  return value.length === source.length
    ? value
    : `${value}\n${LOG_VIEWER_CONTENT_TRUNCATION_MARKER}`;
}

interface LogLineWindow {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

function splitLines(value: string): LogLineWindow {
  const lines: string[] = [];
  let start = 0;
  while (lines.length < MAX_LOG_VIEWER_ENTRIES) {
    const newline = value.indexOf("\n", start);
    if (newline < 0) {
      lines.push(value.slice(start));
      return {
        lines: Object.freeze(
          lines.map((line) =>
            boundedText(line.replace(/\r$/u, ""), MAX_LOG_VIEWER_LINE_LENGTH, ""),
          ),
        ),
        truncated: false,
      };
    }
    lines.push(value.slice(start, newline));
    start = newline + 1;
  }
  return {
    lines: Object.freeze(
      lines.map((line) => boundedText(line.replace(/\r$/u, ""), MAX_LOG_VIEWER_LINE_LENGTH, "")),
    ),
    truncated: true,
  };
}

function materialize(
  lines: readonly PhysicalLogLine[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly PhysicalLogLine[] {
  const start = followTail
    ? Math.max(0, lines.length - limit)
    : Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, lines.length - limit));
  return lines.slice(start, start + limit);
}

function materializeWithVirtualList(
  lines: readonly PhysicalLogLine[],
  limit: number,
  offset: number,
  followTail: boolean,
  anchorId?: string,
): readonly PhysicalLogLine[] {
  if (limit < 1 || lines.length === 0) return [];
  const source: VirtualListDataSource<PhysicalLogLine> = {
    count: lines.length,
    getKey: (index) => {
      const line = lines[index];
      return line === undefined ? `log-missing-${String(index)}` : String(line.id);
    },
    getItem: (index) => {
      const line = lines[index];
      if (line === undefined) throw new Error("log line is missing from its bounded source");
      return line;
    },
    findIndex: (key) => lines.findIndex((line) => String(line.id) === key),
  };
  const virtual = new VirtualList({
    source,
    viewport: { columns: 1, rows: Math.max(1, limit) },
    overscan: 0,
  });
  const anchored =
    anchorId === undefined ? -1 : lines.findIndex((line) => String(line.recordId) === anchorId);
  const start = followTail
    ? Math.max(0, lines.length - limit)
    : anchored >= 0
      ? Math.min(anchored, Math.max(0, lines.length - limit))
      : Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, lines.length - limit));
  const window = virtual.scrollTo(start);
  return window.ok
    ? window.value.rows.map((row) => row.item)
    : materialize(lines, limit, offset, followTail);
}

function resolveLogSelection(
  selection: LogViewerSelection | SelectionController | undefined,
  direct: LogViewerSelection,
): LogViewerSelection | undefined {
  const state =
    selection === undefined ? undefined : "snapshot" in selection ? selection.snapshot : selection;
  if (state === undefined) {
    return Object.values(direct).some((value) => value !== undefined) ? direct : undefined;
  }
  return {
    activeId: state.activeId ?? direct.activeId,
    focusedId: state.focusedId ?? direct.focusedId,
    selectedId: state.selectedId ?? direct.selectedId,
    selectedIds: state.selectedIds ?? direct.selectedIds,
    selectionAnchorId: state.selectionAnchorId ?? direct.selectionAnchorId,
  };
}

function isLogSelected(line: PhysicalLogLine, selection: LogViewerSelection | undefined): boolean {
  if (selection === undefined) return false;
  const ids =
    selection.selectedIds ?? (selection.selectedId === undefined ? [] : [selection.selectedId]);
  return ids.some((id) => String(id) === String(line.id) || String(id) === String(line.recordId));
}

function resolveStatus(status: LogViewerStatus | undefined, count: number): LogViewerStatus {
  if (status !== undefined) return status;
  return count === 0 ? "ready" : "ready";
}

function logSemantics(
  source: UISemantics | undefined,
  label: string,
  count: number,
  semanticCount: string,
  status: LogViewerStatus,
  followTail: boolean,
  paused: boolean,
  overflowed: boolean,
  search: LogSearchSpec,
  disabled: boolean,
): UISemantics {
  const value =
    search.value.length === 0
      ? `${semanticCount} ${count === 1 ? "entry" : "entries"}`
      : `${semanticCount} matching ${semanticCount === "1" ? "entry" : "entries"} of ${String(count)}`;
  const searchDescription =
    search.value.length === 0
      ? undefined
      : `${search.truncated ? `${LOG_VIEWER_SEARCH_TRUNCATION_MARKER}; ` : ""}searching for ${search.value}`;
  return {
    ...source,
    role: "log",
    name: boundedText(source?.name, MAX_LOG_VIEWER_LABEL_LENGTH, label),
    value: boundedText(source?.value, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, value),
    ...(disabled ? { state: { ...source?.state, disabled: true } } : {}),
    live: source?.live ?? (status === "error" ? "assertive" : "polite"),
    description:
      source?.description ??
      [
        ...(searchDescription === undefined ? [] : [searchDescription]),
        ...(paused ? ["paused"] : []),
        followTail ? "following tail" : "scroll position retained",
        ...(overflowed ? ["older entries omitted"] : []),
      ].join("; "),
  };
}

function logNavigationBindings(
  label: string,
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return Object.freeze([
    createActionBinding({
      commandId: "log.previous",
      title: `previous ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.next",
      title: `next ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.page-previous",
      title: `page up ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["PageUp"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.page-next",
      title: `page down ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["PageDown"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.first",
      title: `first ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Home"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.last",
      title: `last ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["End"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.scroll",
      title: `scroll ${label}`,
      disabled,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
  ]);
}

function logBindings(
  navigation: boolean,
  label: string,
  disabled: boolean,
  source: UICommonProps["bindings"],
): UICommonProps["bindings"] {
  const navigationBindings = navigation ? logNavigationBindings(label, disabled) : [];
  if (source === undefined && navigationBindings.length === 0) return undefined;
  return [...(source ?? []), ...navigationBindings];
}

function isLogUnavailable(
  lineCount: number,
  status: LogViewerStatus,
  styleDisabled: boolean,
): boolean {
  return lineCount === 0 || status !== "ready" || styleDisabled;
}

function boundedCount(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_LOG_VIEWER_MATERIALIZED;
  return Math.max(1, Math.min(MAX_LOG_VIEWER_MATERIALIZED, value));
}

function boundedRenderCount(value: number): number {
  return Math.min(MAX_RENDERED_LOG_LINES, boundedCount(value));
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value ?? fallback;
  if (source.length <= maximum) return source;
  const bounded = source.slice(0, maximum);
  return isLeadingSurrogate(bounded.charCodeAt(bounded.length - 1))
    ? bounded.slice(0, -1)
    : bounded;
}

function isLeadingSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
