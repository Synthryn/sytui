import type { CatalogueComponent } from "./component-types.ts";
import type { SelectionController } from "@sytui/controllers";
import type { UICommonProps, UIElement, UIKey } from "@sytui/jsx";
import type {
  LogViewerController,
  LogViewerFilter,
  LogViewerSelection,
} from "./log-viewer-model.ts";
import { renderLogViewer } from "./log-viewer-rendering.ts";
import { withResponsiveColumns } from "./responsive.ts";

export { LogViewerController, MAX_LOG_VIEWER_RETENTION } from "./log-viewer-model.ts";
export type {
  LogViewerControllerOptions,
  LogViewerFilter,
  LogViewerSelection,
  LogViewerSnapshot,
} from "./log-viewer-model.ts";
export {
  DEFAULT_LOG_VIEWER_MATERIALIZED,
  MAX_LOG_VIEWER_ENTRIES,
  MAX_LOG_VIEWER_MATERIALIZED,
  MAX_LOG_VIEWER_LINE_LENGTH,
  MAX_LOG_VIEWER_LABEL_LENGTH,
  MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH,
  MAX_LOG_VIEWER_SEARCH_LENGTH,
  LOG_VIEWER_TRUNCATION_MARKER,
  LOG_VIEWER_CONTENT_TRUNCATION_MARKER,
  LOG_VIEWER_SEARCH_TRUNCATION_MARKER,
} from "./log-viewer-validation.ts";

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

/** Short name used by product direction while retaining the existing export. */
export const LogView = LogViewer;
