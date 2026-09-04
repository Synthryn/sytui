import {
  createElement,
  createViewportElement,
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  boundedChildDimension,
  boundedOffset,
  normalizeFrame,
  normalizeScrollback,
  normalizeState,
  resolveSelection,
} from "./terminal-surface-controller.ts";
import {
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_ROWS,
  type TerminalSurfaceControllerLike,
  type TerminalSurfaceFrame,
  type TerminalSurfaceProps,
  type TerminalSurfaceSelection,
  type TerminalSurfaceState,
} from "./terminal-surface-types.ts";
import { ScrollArea, createScrollBarModel } from "./scroll-area.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { DEFAULT_COLUMNS, DEFAULT_ROWS } from "./catalogue/shell-policy.ts";
import { FailureState, LoadingState } from "./states.ts";

export {
  TERMINAL_SURFACE_DISCLOSURE,
  TERMINAL_SURFACE_PROTOCOL,
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_ROWS,
  MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS,
  MAX_TERMINAL_SURFACE_LINE_LENGTH,
  MAX_TERMINAL_SURFACE_INPUT_BYTES,
  MAX_TERMINAL_SURFACE_POINTER_CAPTURES,
} from "./terminal-surface-types.ts";
export type {
  TerminalSurfaceControllerOptions,
  TerminalSurfaceFrame,
  TerminalSurfacePoint,
  TerminalSurfaceSelection,
  TerminalSurfaceSize,
  TerminalSurfaceSnapshot,
  TerminalSurfaceState,
  TerminalSurfaceViewport,
  TerminalSurfaceProps,
  TerminalSurfaceControllerLike,
} from "./terminal-surface-types.ts";
export { TerminalSurfaceController } from "./terminal-surface-controller.ts";

/** Presents a caller-owned child terminal frame through the normal cell scene. */
export const TerminalSurface: CatalogueComponent<TerminalSurfaceProps> = (
  props: TerminalSurfaceProps,
): UIElement => {
  if (needsViewport(props)) {
    const fallback = renderTerminalSurface({
      ...props,
      columns: explicitDimension(props.columns, DEFAULT_COLUMNS),
      rows: explicitDimension(props.rows, DEFAULT_ROWS),
    });
    return createViewportElement(
      ({ viewport: liveViewport }) =>
        renderTerminalSurface({
          ...props,
          columns: explicitDimension(props.columns, liveViewport.columns),
          rows: explicitDimension(props.rows, liveViewport.rows),
        }),
      undefined,
      fallback.key,
      fallback,
    );
  }
  return renderTerminalSurface({
    ...props,
    columns: explicitDimension(props.columns, DEFAULT_COLUMNS),
    rows: explicitDimension(props.rows, DEFAULT_ROWS),
  });
};

function renderTerminalSurface(
  props: TerminalSurfaceProps & { readonly columns: number; readonly rows: number },
): UIElement {
  const options = surfaceOptions(props);
  const content = surfaceContent(options);
  const scrollbar = createScrollBarModel({
    contentSize: options.contentRows,
    viewportSize: options.rows,
    offset: options.offsetRow,
    visibility: "auto",
  });
  const bindings = Object.freeze([...(options.bindings ?? []), ...surfaceBindings(options)]);
  return ScrollArea({
    ...options.rest,
    children: options.children === undefined ? content : [...content, options.children],
    label: options.label,
    offsetColumn: boundedOffset(options.offsetColumn, options.maxOffsetColumn),
    offsetRow: scrollbar.offset,
    scrollbar,
    bindings: options.unavailable ? disableBindings(bindings) : bindings,
    style: mergeInteraction(
      mergeLayout(options.rest.style, {
        direction: "column",
        width: fraction(1),
        height: cells(options.rows),
        overflow: "scroll",
        overflowX: "scroll",
        overflowY: "scroll",
      }),
      { disabled: options.unavailable, focusable: options.interactive },
    ),
    semantics: surfaceSemantics(options, surfaceValue(options, scrollbar.offset)),
  });
}

interface SurfaceOptions {
  readonly children: TerminalSurfaceProps["children"];
  readonly bindings: TerminalSurfaceProps["bindings"];
  readonly frame: TerminalSurfaceFrame | null;
  readonly scrollback: readonly string[];
  readonly state: TerminalSurfaceState;
  readonly error: string | undefined;
  readonly label: string;
  readonly loadingLabel: string;
  readonly exitedLabel: string;
  readonly errorLabel: string;
  readonly unsupportedLabel: string;
  readonly closedLabel: string;
  readonly disclosure: string;
  readonly columns: number;
  readonly rows: number;
  readonly offsetColumn: number;
  readonly offsetRow: number;
  readonly selection: TerminalSurfaceSelection | null;
  readonly focused: boolean;
  readonly focusCommandId: string;
  readonly copyCommandId: string;
  readonly captureCommandId: string;
  readonly scrollCommandId: string;
  readonly unavailable: boolean;
  readonly interactive: boolean;
  readonly contentRows: number;
  readonly maxOffsetColumn: number;
  readonly rest: UICommonProps;
}

function surfaceOptions(
  props: TerminalSurfaceProps & { readonly columns: number; readonly rows: number },
): SurfaceOptions {
  const input = surfaceInputs(props);
  const snapshot = input.controller?.snapshot;
  const frame = normalizeFrame(snapshot === undefined ? (input.frame ?? null) : snapshot.frame);
  const scrollback = normalizeScrollback(
    snapshot === undefined ? input.scrollback : snapshot.scrollback,
  );
  const state = normalizeState(
    input.state ?? input.status ?? snapshot?.state ?? defaultState(frame),
  );
  const safeColumns = boundedChildDimension(input.columns, MAX_TERMINAL_SURFACE_COLUMNS);
  const safeRows = boundedChildDimension(input.rows, MAX_TERMINAL_SURFACE_ROWS);
  const offsetColumn = snapshot?.viewport.offsetColumn ?? input.offsetColumn;
  const offsetRow = snapshot?.viewport.offsetRow ?? input.offsetRow;
  const selection = resolveSelection(input.selection ?? snapshot?.selection, frame, scrollback);
  const focused = input.focused ?? snapshot?.focused ?? false;
  const interactive = isInteractive(state, frame);
  const contentRows = Math.max(1, scrollback.length + (frame?.rows ?? 0));
  const contentColumns = Math.max(1, frame?.columns ?? safeColumns);
  return {
    children: input.children,
    bindings: input.bindings,
    frame,
    scrollback,
    state,
    error: input.error,
    label: boundedText(input.label, "terminal"),
    loadingLabel: boundedText(input.loadingLabel, "loading terminal..."),
    exitedLabel: boundedText(input.exitedLabel, "terminal exited"),
    errorLabel: boundedText(input.errorLabel, "terminal unavailable"),
    unsupportedLabel: boundedText(input.unsupportedLabel, "terminal unsupported"),
    closedLabel: boundedText(input.closedLabel, "terminal closed"),
    disclosure: boundedText(input.disclosure, "embedded child terminal"),
    columns: safeColumns,
    rows: safeRows,
    offsetColumn,
    offsetRow,
    selection,
    focused,
    focusCommandId: input.focusCommandId,
    copyCommandId: input.copyCommandId,
    captureCommandId: input.captureCommandId,
    scrollCommandId: input.scrollCommandId,
    unavailable: !interactive,
    interactive,
    contentRows,
    maxOffsetColumn: Math.max(0, contentColumns - safeColumns),
    rest: input.rest,
  };
}

interface SurfaceInputs {
  readonly children: TerminalSurfaceProps["children"];
  readonly controller: TerminalSurfaceControllerLike | undefined;
  readonly bindings: TerminalSurfaceProps["bindings"];
  readonly frame: TerminalSurfaceFrame | null | undefined;
  readonly scrollback: readonly string[] | undefined;
  readonly state: TerminalSurfaceState | undefined;
  readonly status: TerminalSurfaceState | undefined;
  readonly error: string | undefined;
  readonly label: string;
  readonly loadingLabel: string;
  readonly exitedLabel: string;
  readonly errorLabel: string;
  readonly unsupportedLabel: string;
  readonly closedLabel: string;
  readonly disclosure: string;
  readonly columns: number;
  readonly rows: number;
  readonly offsetColumn: number;
  readonly offsetRow: number;
  readonly selection: TerminalSurfaceProps["selection"];
  readonly focused: boolean | undefined;
  readonly focusCommandId: string;
  readonly copyCommandId: string;
  readonly captureCommandId: string;
  readonly scrollCommandId: string;
  readonly rest: UICommonProps;
}

function surfaceInputs(
  props: TerminalSurfaceProps & { readonly columns: number; readonly rows: number },
): SurfaceInputs {
  const {
    children,
    controller,
    frame,
    scrollback,
    state,
    status,
    error,
    label = "terminal",
    loadingLabel = "loading terminal...",
    exitedLabel = "terminal exited",
    errorLabel = "terminal unavailable",
    unsupportedLabel = "terminal unsupported",
    closedLabel = "terminal closed",
    disclosure = "embedded child terminal; rendering remains child-owned and is not migrated or restyled",
    columns,
    rows,
    offsetColumn = 0,
    offsetRow = 0,
    selection,
    focused,
    forceCell: _forceCell,
    focusCommandId = "terminal-surface.focus",
    copyCommandId = "terminal-surface.copy",
    captureCommandId = "terminal-surface.capture",
    scrollCommandId = "terminal-surface.scroll",
    bindings,
    ...rest
  } = props;
  return {
    children,
    controller,
    bindings,
    frame,
    scrollback,
    state,
    status,
    error,
    label,
    loadingLabel,
    exitedLabel,
    errorLabel,
    unsupportedLabel,
    closedLabel,
    disclosure,
    columns,
    rows,
    offsetColumn,
    offsetRow,
    selection,
    focused,
    focusCommandId,
    copyCommandId,
    captureCommandId,
    scrollCommandId,
    rest,
  };
}

function surfaceContent(options: SurfaceOptions): readonly UIElement[] {
  if (!options.interactive || options.frame === null) {
    const state = statusChild(options);
    return state === undefined ? [] : [state];
  }
  return frameRows(options.frame, options.scrollback, options.selection);
}

function frameRows(
  frame: TerminalSurfaceFrame,
  scrollback: readonly string[],
  selection: TerminalSurfaceSelection | null,
): readonly UIElement[] {
  const styles = new Map(frame.styles.map((style) => [style.id, style] as const));
  const spansByRow = new Map<number, TerminalSurfaceFrame["spans"][number][]>();
  for (const span of frame.spans)
    (spansByRow.get(span.row) ?? setRow(spansByRow, span.row)).push(span);
  const rows: UIElement[] = [];
  for (let row = 0; row < scrollback.length; row += 1) {
    rows.push(textRow(scrollback[row] ?? "", row, selection));
  }
  for (let row = 0; row < frame.rows; row += 1) {
    const spans = [...(spansByRow.get(row) ?? [])].toSorted(
      (left, right) => left.startColumn - right.startColumn,
    );
    rows.push(frameRow(frame, row, spans, styles, scrollback.length, selection));
  }
  return Object.freeze(rows);
}

function setRow(
  rows: Map<number, TerminalSurfaceFrame["spans"][number][]>,
  row: number,
): TerminalSurfaceFrame["spans"][number][] {
  const entries: TerminalSurfaceFrame["spans"][number][] = [];
  rows.set(row, entries);
  return entries;
}

function frameRow(
  frame: TerminalSurfaceFrame,
  row: number,
  spans: readonly TerminalSurfaceFrame["spans"][number][],
  styles: ReadonlyMap<string, TerminalSurfaceFrame["styles"][number]>,
  rowOffset: number,
  selection: TerminalSurfaceSelection | null,
): UIElement {
  const content: UIElement[] = [];
  const entries = frameEntries(frame, row, spans, styles);
  let column = 0;
  for (const [index, entry] of entries.entries()) {
    if (entry.startColumn > column)
      content.push(NativeText({ text: " ".repeat(entry.startColumn - column) }));
    const selected = selectedSpan(selection, rowOffset + row, entry.startColumn, entry.width);
    content.push(
      createElement(
        "text",
        cleanProps({
          text: entry.text,
          style: entry.style,
          ...(entry.semanticOwner === undefined
            ? {}
            : {
                semantics: {
                  role: "cell",
                  name: entry.semanticOwner,
                  value: entry.text,
                  state: { selected },
                },
              }),
        }),
        undefined,
        `terminal-span-${String(rowOffset + row)}-${String(entry.startColumn)}-${String(index)}`,
      ),
    );
    column = Math.max(column, entry.startColumn + entry.width);
  }
  if (content.length === 0) content.push(NativeText({ text: " " }));
  const rowNumber = rowOffset + row;
  return NativeView(
    cleanProps({
      children: content,
      label: `terminal row ${String(rowNumber + 1)}`,
      style: {
        layout: {
          direction: "row",
          width: cells(Math.max(1, frame.columns)),
          height: cells(1),
          overflow: "clip",
        },
      },
      semantics: {
        role: "row",
        name: `terminal row ${String(rowNumber + 1)}`,
        value: rowText(frame, row),
        state: { selected: selectedSpan(selection, rowNumber, 0, frame.columns) },
      },
    }),
  );
}

interface FrameEntry {
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly style: UIStyle | undefined;
  readonly semanticOwner: string | undefined;
}

function frameEntries(
  frame: TerminalSurfaceFrame,
  row: number,
  spans: readonly TerminalSurfaceFrame["spans"][number][],
  styles: ReadonlyMap<string, TerminalSurfaceFrame["styles"][number]>,
): readonly FrameEntry[] {
  const entries: FrameEntry[] = spans.map((span) => ({
    startColumn: span.startColumn,
    width: Math.max(1, span.width),
    text: span.text,
    style: frameStyle(styles.get(span.styleId)),
    semanticOwner: span.semanticOwner,
  }));
  const start = row * frame.columns;
  const end = start + frame.columns;
  for (let index = start; index < end; index += 1) {
    const cell = frame.cells[index];
    if (cell?.kind !== "empty") continue;
    const style = styles.get(cell.styleId);
    if (style === undefined || isDefaultStyle(style)) continue;
    entries.push({
      startColumn: index - start,
      width: 1,
      text: " ",
      style: frameStyle(style),
      semanticOwner: undefined,
    });
  }
  return entries.toSorted((left, right) => left.startColumn - right.startColumn);
}

function isDefaultStyle(style: TerminalSurfaceFrame["styles"][number]): boolean {
  return (
    style.foreground === "default" &&
    style.background === "default" &&
    style.attributes.length === 0
  );
}

function textRow(text: string, row: number, selection: TerminalSurfaceSelection | null): UIElement {
  return NativeView(
    cleanProps({
      children: NativeText({ text }),
      label: `terminal row ${String(row + 1)}`,
      style: {
        layout: {
          direction: "row",
          width: cells(Math.max(1, text.length)),
          height: cells(1),
          overflow: "clip",
        },
      },
      semantics: {
        role: "row",
        name: `terminal row ${String(row + 1)}`,
        value: text,
        state: { selected: selectedSpan(selection, row, 0, Math.max(1, text.length)) },
      },
    }),
  );
}

function frameStyle(
  style: TerminalSurfaceFrame["styles"][number] | undefined,
): UIStyle | undefined {
  return style === undefined
    ? undefined
    : {
        paint: {
          foreground: style.foreground,
          background: style.background,
          emphasis: style.attributes,
        },
      };
}

function statusChild(options: SurfaceOptions): UIElement | undefined {
  if (options.state === "running" && options.frame === null)
    return LoadingState({ message: options.loadingLabel });
  if (options.state === "loading") return LoadingState({ message: options.loadingLabel });
  if (options.state === "failed")
    return FailureState({ message: options.error ?? options.errorLabel });
  if (options.state === "exited") return NativeText({ text: options.exitedLabel });
  if (options.state === "unsupported") return NativeText({ text: options.unsupportedLabel });
  if (options.state === "closed") return NativeText({ text: options.closedLabel });
  return undefined;
}

function surfaceBindings(
  options: SurfaceOptions,
): readonly ReturnType<typeof createActionBinding>[] {
  const disabled = options.unavailable;
  return Object.freeze([
    createActionBinding({
      commandId: options.scrollCommandId,
      title: `scroll ${options.label}`,
      disabled,
      keyboardRoutes: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].map((key) => ({
        keys: [key],
      })),
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
    createActionBinding({
      commandId: options.focusCommandId,
      title: `focus ${options.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
    createActionBinding({
      commandId: options.copyCommandId,
      title: `copy ${options.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Control+Shift+C"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.captureCommandId,
      title: `capture ${options.label} pointer`,
      disabled,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    }),
  ]);
}

function surfaceSemantics(options: SurfaceOptions, value: string): UISemantics {
  const cursor = options.frame?.cursor;
  const cursorText =
    cursor === null || cursor === undefined
      ? "cursor unavailable"
      : `cursor ${String(cursor.column)},${String(cursor.row)}${cursor.visible ? " visible" : " hidden"}`;
  const status = `${options.state}; ${options.frame?.columns ?? 0}x${options.frame?.rows ?? 0}; ${String(options.scrollback.length)} scrollback rows; ${cursorText}${options.focused ? "; focused" : ""}`;
  return withRole(
    {
      ...options.rest.semantics,
      name: options.rest.semantics?.name ?? options.label,
      value: options.rest.semantics?.value ?? value,
      description: options.rest.semantics?.description ?? `${options.disclosure}; ${status}`,
      state: { ...options.rest.semantics?.state, disabled: options.unavailable },
      live: options.rest.semantics?.live ?? (options.state === "failed" ? "assertive" : "off"),
    },
    "region",
    options.label,
  );
}

function surfaceValue(options: SurfaceOptions, offsetRow: number): string {
  return `${options.state} ${options.frame?.columns ?? 0}x${options.frame?.rows ?? 0} at row ${String(offsetRow)}${options.scrollback.length > 0 ? ` with ${String(options.scrollback.length)} scrollback rows` : ""}${options.focused ? " focused" : ""}`;
}

function selectedSpan(
  selection: TerminalSurfaceSelection | null,
  row: number,
  column: number,
  width: number,
): boolean {
  if (selection === null || width < 1) return false;
  const start = orderedPoint(selection.anchor, selection.extent);
  const end = endingPoint(selection.anchor, selection.extent);
  if (row < start.row || row > end.row) return false;
  const left = row === start.row ? start.column : 0;
  const right = row === end.row ? end.column : MAX_TERMINAL_SURFACE_COLUMNS - 1;
  return column <= right && column + width - 1 >= left;
}

function rowText(frame: TerminalSurfaceFrame, row: number): string {
  let text = "";
  let column = 0;
  for (const span of frame.spans
    .filter((candidate) => candidate.row === row)
    .toSorted((left, right) => left.startColumn - right.startColumn)) {
    if (span.startColumn > column) text += " ".repeat(span.startColumn - column);
    text += span.text;
    column = Math.max(column, span.startColumn + span.width);
  }
  return text;
}

function orderedPoint(
  left: TerminalSurfaceSelection["anchor"],
  right: TerminalSurfaceSelection["extent"],
): TerminalSurfaceSelection["anchor"] {
  return left.row < right.row || (left.row === right.row && left.column <= right.column)
    ? left
    : right;
}

function endingPoint(
  left: TerminalSurfaceSelection["anchor"],
  right: TerminalSurfaceSelection["extent"],
): TerminalSurfaceSelection["anchor"] {
  return orderedPoint(left, right) === left ? right : left;
}

function needsViewport(props: TerminalSurfaceProps): boolean {
  return (
    props.columns === undefined ||
    props.columns === "auto" ||
    props.rows === undefined ||
    props.rows === "auto"
  );
}

function explicitDimension(value: number | "auto" | undefined, fallback: number): number {
  return value === undefined || value === "auto" ? fallback : value;
}

function defaultState(frame: TerminalSurfaceFrame | null): TerminalSurfaceState {
  return frame === null ? "loading" : "running";
}

function isInteractive(state: TerminalSurfaceState, frame: TerminalSurfaceFrame | null): boolean {
  return frame !== null && (state === "running" || state === "exited");
}

function boundedText(value: string, fallback: string): string {
  if (typeof value !== "string" || value.trim().length === 0) return fallback;
  return value.length <= 16_384 ? value : value.slice(0, 16_384);
}
