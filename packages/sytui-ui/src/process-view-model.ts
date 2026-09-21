import type {
  ProcessSessionController,
  ProcessSessionOutputChunk,
  ProcessSessionSnapshot,
  SelectionController,
} from "@sytui/controllers";
import type { UICommonProps, UIKey } from "@sytui/jsx";

import {
  boundedText,
  outputCountFor,
  resolveOutputEntries,
  MAX_PROCESS_VIEW_LABEL_LENGTH,
  type NormalizedProcessOutput,
} from "./process-view-validation.ts";
import {
  processSummary,
  resolveOutputStatus,
  resolveProcessStatus,
} from "./process-view-snapshot.ts";
import type { UIPartStyles } from "./component-types.ts";
import type { LogViewerEntry, LogViewerFilter, LogViewerSelection } from "./log-viewer.ts";
import type { LogViewerController } from "./log-viewer-model.ts";

/** A presentation state that remains meaningful when colour is unavailable. */
export type ProcessViewStatus =
  | "idle"
  | "starting"
  | "running"
  | "stopping"
  | "exited"
  | "failed"
  | "closed"
  | "cancelled"
  | "restarting";

export type ProcessViewPartStyles = UIPartStyles<
  "root" | "status" | "controls" | "control" | "cancel" | "restart" | "output" | "empty" | "error"
>;

export type ProcessViewOutput = LogViewerEntry | ProcessSessionOutputChunk | string;

export interface ProcessViewProps extends UICommonProps {
  /** The caller-owned process lifecycle and supervision boundary. */
  readonly controller?: ProcessSessionController;
  /** An immutable snapshot override for hosts that already own render state. */
  readonly snapshot?: ProcessSessionSnapshot;
  /** Explicit status override for headless or preview renders. */
  readonly status?: ProcessViewStatus;
  /** Alias for status-oriented callers. */
  readonly state?: ProcessViewStatus;
  /** Already-drained process output or log records; rendering never drains a session. */
  readonly output?: readonly ProcessViewOutput[];
  /** Alias for callers that keep process chunks separate from log records. */
  readonly outputChunks?: readonly ProcessSessionOutputChunk[];
  readonly entries?: readonly LogViewerEntry[];
  readonly lines?: readonly string[];
  /** Optional retained log state; ProcessView never supervises the process. */
  readonly logController?: LogViewerController;
  readonly label?: string;
  readonly outputLabel?: string;
  readonly maxMaterialized?: number;
  readonly offset?: number;
  readonly followTail?: boolean;
  readonly paused?: boolean;
  readonly filter?: LogViewerFilter;
  readonly selection?: LogViewerSelection | SelectionController;
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
  readonly selectionAnchorId?: UIKey | null;
  readonly search?: string;
  readonly query?: string;
  readonly caseSensitive?: boolean;
  readonly selectable?: boolean;
  readonly noColor?: boolean;
  readonly navigation?: boolean;
  readonly showControls?: boolean;
  readonly cancelCommandId?: string;
  readonly restartCommandId?: string;
  readonly cancelLabel?: string;
  readonly restartLabel?: string;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  /** Caller-owned lifecycle text used when a state-specific label is absent. */
  readonly message?: string;
  readonly partStyles?: ProcessViewPartStyles;
  readonly columns?: number;
}

export interface ProcessViewRenderModel {
  readonly label: string;
  readonly outputCount: number;
  readonly outputEntries: readonly LogViewerEntry[] | undefined;
  readonly outputTruncated: boolean;
  readonly outputStatus: "error" | "loading" | "ready";
  readonly processStatus: ProcessViewStatus;
  readonly snapshot: ProcessSessionSnapshot | undefined;
  readonly summary: string;
}

export function resolveProcessView(
  props: ProcessViewProps & { readonly columns: number },
): ProcessViewRenderModel {
  const label = boundedText(props.label ?? "process", MAX_PROCESS_VIEW_LABEL_LENGTH, "process");
  const normalizedOutput: NormalizedProcessOutput | undefined = resolveOutputEntries({
    output: props.output,
    outputChunks: props.outputChunks,
    entries: props.entries,
    lines: props.lines,
  });
  const outputTruncated = normalizedOutput?.omitted ?? false;
  const outputEntries = normalizedOutput?.entries;
  const snapshot = props.snapshot ?? props.controller?.snapshot;
  const processStatus = resolveProcessStatus(snapshot, props.status ?? props.state);
  const outputCount = outputCountFor(outputEntries, props.lines, props.logController);
  return {
    label,
    outputCount,
    outputEntries,
    outputTruncated,
    outputStatus: resolveOutputStatus(processStatus, outputCount),
    processStatus,
    snapshot,
    summary: processSummary(processStatus, snapshot),
  };
}
