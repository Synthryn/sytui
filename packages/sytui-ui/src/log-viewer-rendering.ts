import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";
import { disableBindings, fraction, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps, scopedView } from "./component-utils.ts";
import { Text, type TextProps } from "./controls.ts";
import { EmptyState, FailureState, LoadingState } from "./states.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import type { LogViewerSelection } from "./log-viewer-model.ts";
import type { LogViewerLevel, LogViewerProps, LogViewerStatus } from "./log-viewer.ts";
import {
  isLogSelected,
  logBindings,
  logSemantics,
  resolveLogSelection,
} from "./log-viewer-actions.ts";
import { prepareLogWindow, type PhysicalLogLine } from "./log-viewer-filtering.ts";
import {
  DEFAULT_LOG_VIEWER_MATERIALIZED,
  LOG_VIEWER_TRUNCATION_MARKER,
  MAX_LOG_VIEWER_LABEL_LENGTH,
  MAX_LOG_VIEWER_LINE_LENGTH,
  MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH,
  boundedRenderCount,
  boundedText,
  isLogUnavailable,
  resolveStatus,
} from "./log-viewer-validation.ts";

export function renderLogViewer(props: LogViewerProps & { readonly columns: number }): UIElement {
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
  const status = resolveStatus(requestedStatus);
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
