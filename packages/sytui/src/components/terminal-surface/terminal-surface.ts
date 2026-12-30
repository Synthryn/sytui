import {
  createElement,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { CellSurface, CellSurfaceFrame } from "../../core/cell-surface.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_ROWS,
  TERMINAL_SURFACE_PROTOCOL,
  type TerminalSurfaceControllerLike,
  type TerminalSurfaceState,
} from "./terminal-surface-types.ts";
import {
  boundedCells,
  columnsWide,
  IN_CELLS,
  rowsHigh,
  safeText,
} from "../shared/cell-fallback.ts";
import {
  screenRows,
  useHostedChild,
  type HostedChild,
  type TerminalSurfaceProcessProps,
} from "./terminal-surface-hosted.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useLocale } from "../shared/i18n.ts";
import { defineStrings } from "../shared/strings.ts";

export { MAX_TERMINAL_SURFACE_COLUMNS, MAX_TERMINAL_SURFACE_ROWS };
export type { CellSurface, CellSurfaceFrame, TerminalSurfaceState };

const TERMINAL_SURFACE_CLASS_NAME = "flex-col overflow-hidden";

export interface TerminalSurfaceRenderProps extends RenderValues {
  /** The surface shows no frame: loading, failed, closed or unsupported. */
  isDisabled: boolean;
  state: TerminalSurfaceState;
}

export interface TerminalSurfaceProps
  extends Omit<RenderProps<TerminalSurfaceRenderProps>, "children">, TerminalSurfaceProcessProps {
  id?: string;
  /** The child's current frame; wrap it in a `CellSurface` to replace it frame by frame. */
  frame?: CellSurfaceFrame | null;
  /** An admitted cell surface; its `frame` is read on every render. */
  surface?: CellSurface;
  /** A controller snapshot supplies frame, scrollback, state and viewport; render again when it changes. */
  controller?: TerminalSurfaceControllerLike;
  /** Plain-text rows above the frame. */
  scrollback?: readonly string[];
  /** Default `"running"` with a frame, `"loading"` without. */
  state?: TerminalSurfaceState;
  error?: string;
  /** Accessible name. Default `"terminal"`. */
  label?: string;
  loadingLabel?: string;
  exitedLabel?: string;
  errorLabel?: string;
  unsupportedLabel?: string;
  closedLabel?: string;
  /** Cells wide, 1 to 512. Default: the frame's columns. */
  columns?: number;
  /** Cells high, 1 to 512. Default: the frame's rows. */
  rows?: number;
  /** The first row of scrollback plus frame that the box shows. Default 0. */
  offsetRow?: number;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

type Span = CellSurfaceFrame["spans"][number];
type Style = CellSurfaceFrame["styles"][number];

interface Segment {
  readonly text: string;
  readonly styleId: string;
}

/** The text of one frame row with its style runs; empty cells are blanks, a head carries its span's text. */
function rowSegments(
  frame: CellSurfaceFrame,
  row: number,
  spans: ReadonlyMap<string, Span>,
): Segment[] {
  const out: Segment[] = [];
  const push = (text: string, styleId: string): void => {
    const last = out.at(-1);
    if (last?.styleId === styleId) out[out.length - 1] = { text: last.text + text, styleId };
    else out.push({ text, styleId });
  };
  for (let column = 0; column < frame.columns; column += 1) {
    const cell = frame.cells[row * frame.columns + column];
    if (cell?.kind === "head") {
      const span = spans.get(cell.spanId);
      if (span !== undefined) push(span.text, span.styleId);
    } else if (cell?.kind === "empty") push(" ", cell.styleId);
  }
  return out;
}

function styleOf(style: Style | undefined): CSSProperties | undefined {
  if (style === undefined) return undefined;
  const inverse = style.attributes.includes("inverse");
  const foreground = style.foreground === "default" ? undefined : style.foreground;
  const background = style.background === "default" ? undefined : style.background;
  const out: CSSProperties = {
    color: inverse ? (background ?? "black") : foreground,
    backgroundColor: inverse ? (foreground ?? "white") : background,
  };
  if (style.attributes.includes("bold")) out.fontWeight = "bold";
  if (style.attributes.includes("italic")) out.fontStyle = "italic";
  if (style.attributes.includes("underline")) out.textDecoration = "underline";
  if (style.attributes.includes("dim")) out.opacity = 0.6;
  return out;
}

function frameRows(frame: CellSurfaceFrame, from: number, to: number, key: string): ReactElement[] {
  const spans = new Map(frame.spans.map((span) => [span.id, span] as const));
  const styles = new Map(frame.styles.map((style) => [style.id, style] as const));
  const rows: ReactElement[] = [];
  for (let row = from; row < Math.min(to, frame.rows); row += 1) {
    rows.push(
      createElement(
        "div",
        {
          key: `${key}${String(row)}`,
          className: "flex flex-row",
          style: { height: rowsHigh(1), width: columnsWide(frame.columns) },
        },
        rowSegments(frame, row, spans).map((segment, index) =>
          createElement(
            "span",
            {
              key: index,
              className: "font-mono",
              ...IN_CELLS,
              style: styleOf(styles.get(segment.styleId)),
            },
            segment.text,
          ),
        ),
      ),
    );
  }
  return rows;
}

function textRow(text: string, key: string): ReactElement {
  return createElement(
    "div",
    { key, className: "flex flex-row", style: { height: rowsHigh(1) } },
    createElement("span", { className: "font-mono", ...IN_CELLS }, text),
  );
}

const surfaceString = defineStrings("terminalSurface", {
  en: {
    loading: "loading terminal...",
    failed: "terminal unavailable",
    exited: "terminal exited",
    unsupported: "terminal unsupported",
    closed: "terminal closed",
  },
  de: {
    loading: "Terminal wird geladen...",
    failed: "Terminal nicht verfügbar",
    exited: "Terminal beendet",
    unsupported: "Terminal nicht unterstützt",
    closed: "Terminal geschlossen",
  },
  ja: {
    loading: "端末を読み込み中...",
    failed: "端末を利用できません",
    exited: "端末は終了しました",
    unsupported: "端末はサポートされていません",
    closed: "端末は閉じられました",
  },
  he: {
    loading: "טוען מסוף...",
    failed: "המסוף אינו זמין",
    exited: "המסוף נסגר",
    unsupported: "המסוף אינו נתמך",
    closed: "המסוף סגור",
  },
});

function statusLine(
  props: TerminalSurfaceProps,
  state: TerminalSurfaceState,
  hasFrame: boolean,
  locale: string,
): string | undefined {
  if (state === "loading" || (state === "running" && !hasFrame)) {
    return safeText(props.loadingLabel, surfaceString(locale, "loading"));
  }
  if (state === "failed")
    return safeText(props.error, safeText(props.errorLabel, surfaceString(locale, "failed")));
  if (state === "exited" && !hasFrame)
    return safeText(props.exitedLabel, surfaceString(locale, "exited"));
  if (state === "unsupported")
    return safeText(props.unsupportedLabel, surfaceString(locale, "unsupported"));
  if (state === "closed") return safeText(props.closedLabel, surfaceString(locale, "closed"));
  return undefined;
}

type Snapshot = NonNullable<TerminalSurfaceProps["controller"]>["snapshot"];

function bodyRows(
  props: TerminalSurfaceProps,
  snapshot: Snapshot | undefined,
  frame: CellSurfaceFrame | null,
  state: TerminalSurfaceState,
  rows: number,
  hosted: HostedChild | null,
  locale: string,
): ReactNode[] {
  if (hosted?.screen !== undefined && (state === "running" || state === "exited")) {
    return screenRows(hosted.screen).slice(0, rows);
  }
  if (frame === null || (state !== "running" && state !== "exited")) {
    const line = statusLine(props, state, frame !== null, locale);
    return line === undefined ? [] : [textRow(line, "status")];
  }
  const scrollback = snapshot?.scrollback ?? props.scrollback ?? [];
  const offsetRow = Math.max(0, Math.trunc(snapshot?.viewport.offsetRow ?? props.offsetRow ?? 0));
  const history = scrollback.slice(offsetRow, offsetRow + rows);
  const start = Math.max(0, offsetRow - scrollback.length);
  return [
    ...history.map((text, index) => textRow(text, `s${String(offsetRow + index)}`)),
    ...frameRows(frame, start, start + rows - history.length, "f"),
  ];
}

function valueText(
  state: TerminalSurfaceState,
  frame: CellSurfaceFrame | null,
  history: number,
): string {
  const size = `${String(frame?.columns ?? 0)}x${String(frame?.rows ?? 0)}`;
  return `${state} ${size}${history > 0 ? ` with ${String(history)} scrollback rows` : ""}`;
}

function suppliedSource(props: TerminalSurfaceProps): {
  readonly snapshot: Snapshot | undefined;
  readonly surface: CellSurface | undefined;
  readonly frame: CellSurfaceFrame | null;
} {
  const snapshot = props.controller?.snapshot;
  const surface = snapshot?.surface ?? props.surface;
  const frame =
    surface?.disposed === true ? null : (surface?.frame ?? snapshot?.frame ?? props.frame ?? null);
  return { snapshot, surface, frame };
}

/**
 * Lays a child terminal's cells out as text rows. The frame comes from the caller or from `command`,
 * whose process lives exactly as long as the surface is mounted.
 */
export function TerminalSurface(props: TerminalSurfaceProps): ReactElement {
  const { locale } = useLocale();
  const { snapshot, surface, frame } = suppliedSource(props);
  const label = safeText(props.label, "terminal", 16_384);
  const columns = boundedCells(
    props.columns ?? frame?.columns ?? 80,
    "TerminalSurface columns",
    MAX_TERMINAL_SURFACE_COLUMNS,
  );
  const rows = boundedCells(
    props.rows ?? frame?.rows ?? 24,
    "TerminalSurface rows",
    MAX_TERMINAL_SURFACE_ROWS,
  );
  const hosted = useHostedChild(props, columns, rows);
  const state =
    props.state ?? hosted?.state ?? snapshot?.state ?? (frame === null ? "loading" : "running");
  const shown = (frame !== null || hosted?.screen !== undefined) && isShown(state);
  const error = props.error ?? hosted?.error;
  const children = bodyRows(
    error === undefined ? props : { ...props, error },
    snapshot,
    frame,
    state,
    rows,
    hosted,
    locale,
  );
  const resolved = useRenderProps({
    ...props,
    children: undefined,
    values: { isDisabled: !shown, state },
    defaultClassName: TERMINAL_SURFACE_CLASS_NAME,
  });
  const history =
    hosted?.screen?.historyRows ?? (snapshot?.scrollback ?? props.scrollback ?? []).length;
  return createElement(
    "custom-surface",
    {
      ...toIntrinsicProps({
        ...props,
        onEscape: undefined,
        onExit: undefined,
        onError: undefined,
        onTitle: undefined,
        onBell: undefined,
        onClipboardWrite: undefined,
        onInputRefused: undefined,
        ...resolved,
        ...hosted?.handlers,
        // The columns of a terminal count from the left in every language.
        dir: "ltr",
        role: "region",
        "aria-label": label,
        "aria-valuetext": valueText(state, frame, history),
        "aria-disabled": !shown,
        children: undefined,
        style: { ...resolved.style, width: columnsWide(columns), height: rowsHigh(rows) },
      }),
      alt: label,
      protocol: surface?.protocol ?? TERMINAL_SURFACE_PROTOCOL,
    },
    ...children,
  );
}

function isShown(state: TerminalSurfaceState): boolean {
  return state === "running" || state === "exited";
}
