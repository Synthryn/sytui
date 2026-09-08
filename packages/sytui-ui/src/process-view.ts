import {
  boundedGraphemePrefix,
  type ProcessSessionController,
  type ProcessSessionOutputChunk,
  type ProcessSessionSnapshot,
  type SelectionController,
} from "@sytui/controllers";
import {
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { Button, Text, type TextProps } from "./controls.ts";
import {
  LogViewer,
  type LogViewerEntry,
  type LogViewerFilter,
  type LogViewerSelection,
} from "./log-viewer.ts";
import type { LogViewerController } from "./log-viewer-model.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import { mergeUIClassName } from "./theme.ts";

export const MAX_PROCESS_VIEW_LABEL_LENGTH = 4_096;
export const MAX_PROCESS_VIEW_STATUS_LENGTH = 4_096;
export const MAX_PROCESS_VIEW_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_PROCESS_VIEW_OUTPUT_CHUNKS = 8_192;
export const PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER = "process: older output omitted";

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

/** Present one supervised process without creating another lifecycle owner. */
export const ProcessView: CatalogueComponent<ProcessViewProps> = (
  props: ProcessViewProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => ProcessView(resolvedProps));
  }
  return renderProcessView({ ...props, columns: props.columns });
};

interface ProcessViewRenderModel {
  readonly label: string;
  readonly outputCount: number;
  readonly outputEntries: readonly LogViewerEntry[] | undefined;
  readonly outputTruncated: boolean;
  readonly outputStatus: "error" | "loading" | "ready";
  readonly processStatus: ProcessViewStatus;
  readonly snapshot: ProcessSessionSnapshot | undefined;
  readonly summary: string;
}

function renderProcessView(props: ProcessViewProps & { readonly columns: number }): UIElement {
  return processRoot(props, resolveProcessView(props));
}

function resolveProcessView(
  props: ProcessViewProps & { readonly columns: number },
): ProcessViewRenderModel {
  const label = boundedText(props.label ?? "process", MAX_PROCESS_VIEW_LABEL_LENGTH, "process");
  const normalizedOutput = resolveOutputEntries({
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

function processRoot(
  props: ProcessViewProps & { readonly columns: number },
  model: ProcessViewRenderModel,
): UIElement {
  const {
    partStyles,
    id,
    className: sourceClassName,
    style: sourceStyle,
    semantics: sourceSemantics,
    bindings: sourceBindings,
  } = props;
  const content = processContent(props, model);

  return NativeView(
    cleanProps({
      children: content,
      id,
      className: mergeUIClassName(sourceClassName, partStyles?.root?.className),
      style: mergeLayout(mergeUIStyle(sourceStyle, partStyles?.root?.style), {
        direction: sourceStyle?.layout?.direction ?? "column",
        width: sourceStyle?.layout?.width ?? fraction(1),
        overflow: sourceStyle?.layout?.overflow ?? "clip",
      }),
      bindings: sourceBindings,
      label: model.label,
      semantics: processSemantics(sourceSemantics, model.label, model.processStatus, model.summary),
    }),
  );
}

function processContent(
  props: ProcessViewProps & { readonly columns: number },
  model: ProcessViewRenderModel,
): UIChild[] {
  const {
    children,
    caseSensitive,
    cancelCommandId = "process.cancel",
    cancelLabel: sourceCancelLabel = "cancel",
    errorLabel: sourceErrorLabel,
    emptyLabel: sourceEmptyLabel,
    filter,
    followTail,
    focusedId,
    activeId,
    id,
    loadingLabel: sourceLoadingLabel,
    logController,
    message: sourceMessage,
    maxMaterialized,
    navigation = true,
    noColor = false,
    offset,
    outputLabel: sourceOutputLabel,
    partStyles,
    paused,
    query,
    restartCommandId = "process.restart",
    restartLabel: sourceRestartLabel = "restart",
    selectable = true,
    search,
    selectedId,
    selectedIds,
    selection,
    selectionAnchorId,
    showControls = true,
  } = props;
  const content: UIChild[] = [
    applyStatusPart(
      statusView({
        id,
        label: model.label,
        noColor,
        processStatus: model.processStatus,
        snapshot: model.snapshot,
        summary: model.summary,
      }),
      partStyles,
      model.processStatus,
      model.outputCount,
    ),
  ];
  if (showControls) {
    content.push(
      controlsView({
        cancelCommandId: boundedCommandId(cancelCommandId, "process.cancel"),
        cancelLabel: boundedText(sourceCancelLabel, MAX_PROCESS_VIEW_LABEL_LENGTH, "cancel"),
        controllerActive:
          model.snapshot?.childActive ??
          ["starting", "running", "stopping"].includes(model.processStatus),
        id,
        noColor,
        partStyles,
        processStatus: model.processStatus,
        restartCommandId: boundedCommandId(restartCommandId, "process.restart"),
        restartLabel: boundedText(sourceRestartLabel, MAX_PROCESS_VIEW_LABEL_LENGTH, "restart"),
      }),
    );
  }
  if (model.outputTruncated) content.push(outputTruncationReceipt());
  content.push(
    outputView({
      activeId,
      caseSensitive,
      columns: props.columns,
      emptyLabel: outputEmptyLabel(model.processStatus, sourceEmptyLabel ?? sourceMessage),
      entries: model.outputEntries,
      errorLabel: outputErrorLabel(model.snapshot, sourceErrorLabel ?? sourceMessage),
      filter,
      followTail,
      focusedId,
      id,
      label: boundedText(
        sourceOutputLabel ?? `${model.label} output`,
        MAX_PROCESS_VIEW_LABEL_LENGTH,
        `${model.label} output`,
      ),
      lines: model.outputEntries === undefined ? props.lines : undefined,
      loadingLabel: outputLoadingLabel(model.processStatus, sourceLoadingLabel ?? sourceMessage),
      logController,
      maxMaterialized,
      navigation,
      noColor,
      offset,
      partStyles,
      paused,
      query,
      selectable,
      search,
      selectedId,
      selectedIds,
      selection,
      selectionAnchorId,
      status: model.outputStatus,
    }),
  );
  if (children !== undefined) content.push(children);
  return content;
}

function outputTruncationReceipt(): UIElement {
  return Text({
    text: PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER,
    tone: "muted",
    semantics: {
      role: "status",
      name: "process output truncation",
      value: PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER,
      live: "polite",
    },
  });
}

function outputCountFor(
  entries: readonly LogViewerEntry[] | undefined,
  lines: readonly string[] | undefined,
  controller: LogViewerController | undefined,
): number {
  return controller?.snapshot.entries.length ?? entries?.length ?? lines?.length ?? 0;
}

function outputView(options: {
  readonly activeId: UIKey | null | undefined;
  readonly caseSensitive: boolean | undefined;
  readonly columns: number;
  readonly emptyLabel: string;
  readonly entries: readonly LogViewerEntry[] | undefined;
  readonly errorLabel: string;
  readonly filter: LogViewerFilter | undefined;
  readonly followTail: boolean | undefined;
  readonly focusedId: UIKey | null | undefined;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly lines: readonly string[] | undefined;
  readonly loadingLabel: string;
  readonly logController: LogViewerController | undefined;
  readonly maxMaterialized: number | undefined;
  readonly navigation: boolean;
  readonly noColor: boolean;
  readonly offset: number | undefined;
  readonly partStyles: ProcessViewPartStyles | undefined;
  readonly paused: boolean | undefined;
  readonly query: string | undefined;
  readonly selectable: boolean;
  readonly search: string | undefined;
  readonly selectedId: UIKey | null | undefined;
  readonly selectedIds: readonly UIKey[] | undefined;
  readonly selection: LogViewerSelection | SelectionController | undefined;
  readonly selectionAnchorId: UIKey | null | undefined;
  readonly status: "error" | "loading" | "ready";
}): UIElement {
  return applyPartStyle(
    LogViewer({
      activeId: options.activeId,
      caseSensitive: options.caseSensitive,
      columns: options.columns,
      controller: options.logController,
      emptyLabel: options.emptyLabel,
      entries: options.entries,
      errorLabel: options.errorLabel,
      filter: options.filter,
      focusedId: options.focusedId,
      followTail: options.followTail,
      id: suffixedId(options.id, "output"),
      label: options.label,
      lines: options.lines,
      loadingLabel: options.loadingLabel,
      maxMaterialized: options.maxMaterialized,
      navigation: options.navigation,
      noColor: options.noColor,
      offset: options.offset,
      paused: options.paused,
      query: options.query,
      selectable: options.selectable,
      search: options.search,
      selectedId: options.selectedId,
      selectedIds: options.selectedIds,
      selection: options.selection,
      selectionAnchorId: options.selectionAnchorId,
      status: options.status,
    }),
    options.partStyles?.output,
  );
}

function statusView(options: {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly noColor: boolean;
  readonly processStatus: ProcessViewStatus;
  readonly snapshot: ProcessSessionSnapshot | undefined;
  readonly summary: string;
}): UIElement {
  const text = boundedText(options.summary, MAX_PROCESS_VIEW_STATUS_LENGTH, "status: idle");
  const description = statusDescription(options.snapshot);
  return NativeView(
    cleanProps({
      children: Text({ text, tone: statusTone(options.processStatus, options.noColor) }),
      id: suffixedId(options.id, "status"),
      label: `${options.label} status`,
      style: mergeLayout(undefined, {
        direction: "row",
        width: fraction(1),
        height: cells(1),
        overflow: "clip",
      }),
      semantics: {
        role: "status",
        name: `${options.label} status`,
        value: options.processStatus,
        ...(description === undefined ? {} : { description }),
        live: liveForStatus(options.processStatus),
      },
    }),
  );
}

function controlsView(options: {
  readonly cancelCommandId: string;
  readonly cancelLabel: string;
  readonly controllerActive: boolean;
  readonly id: UIKey | undefined;
  readonly noColor: boolean;
  readonly partStyles: ProcessViewPartStyles | undefined;
  readonly processStatus: ProcessViewStatus;
  readonly restartCommandId: string;
  readonly restartLabel: string;
}): UIElement {
  const cancelDisabled =
    !options.controllerActive ||
    !["starting", "running"].includes(options.processStatus) ||
    options.processStatus === "stopping";
  const restartDisabled =
    options.controllerActive || !["exited", "failed", "cancelled"].includes(options.processStatus);
  const cancel = applyControlPart(
    Button({
      id: suffixedId(options.id, "cancel"),
      label: options.cancelLabel,
      commandId: options.cancelCommandId,
      disabled: cancelDisabled,
      bindings: controlBindings(
        options.cancelCommandId,
        `cancel ${options.cancelLabel}`,
        cancelDisabled,
        ["Control+C", "Escape"],
      ),
      children: Text({
        text: options.cancelLabel,
        tone: options.noColor ? "default" : cancelDisabled ? "muted" : "danger",
      }),
    }),
    options.partStyles,
    "cancel",
  );
  const restart = applyControlPart(
    Button({
      id: suffixedId(options.id, "restart"),
      label: options.restartLabel,
      commandId: options.restartCommandId,
      disabled: restartDisabled,
      bindings: controlBindings(
        options.restartCommandId,
        `restart ${options.restartLabel}`,
        restartDisabled,
        ["r"],
      ),
      children: Text({
        text: options.restartLabel,
        tone: options.noColor ? "default" : restartDisabled ? "muted" : "accent",
      }),
    }),
    options.partStyles,
    "restart",
  );
  return applyPartStyle(
    NativeView(
      cleanProps({
        children: [cancel, restart],
        id: suffixedId(options.id, "controls"),
        label: "process controls",
        style: mergeLayout(undefined, {
          direction: "row",
          width: fraction(1),
          height: cells(1),
          overflow: "clip",
        }),
        semantics: {
          role: "toolbar",
          name: "process controls",
          value: `${String(Number(!cancelDisabled) + Number(!restartDisabled))} available`,
        },
      }),
    ),
    options.partStyles?.controls,
  );
}

function applyControlPart(
  element: UIElement,
  parts: ProcessViewPartStyles | undefined,
  name: "cancel" | "restart",
): UIElement {
  return applyPartStyle(applyPartStyle(element, parts?.control), parts?.[name]);
}

function applyStatusPart(
  element: UIElement,
  parts: ProcessViewPartStyles | undefined,
  processStatus: ProcessViewStatus,
  outputCount: number,
): UIElement {
  const statePart = outputCount === 0 && processStatus !== "failed" ? parts?.empty : undefined;
  const errorPart = processStatus === "failed" ? parts?.error : undefined;
  return applyPartStyle(
    applyPartStyle(applyPartStyle(element, parts?.status), statePart),
    errorPart,
  );
}

function resolveOutputEntries(options: {
  readonly entries: readonly LogViewerEntry[] | undefined;
  readonly lines: readonly string[] | undefined;
  readonly output: readonly ProcessViewOutput[] | undefined;
  readonly outputChunks: readonly ProcessSessionOutputChunk[] | undefined;
}): NormalizedProcessOutput | undefined {
  if (options.entries !== undefined) return { entries: options.entries, omitted: false };
  if (options.output !== undefined) return normalizeOutput(options.output);
  if (options.outputChunks !== undefined)
    return normalizeOutputItems(options.outputChunks.map((chunk, index) => ({ chunk, index })));
  return undefined;
}

interface NormalizedProcessOutput {
  readonly entries: readonly LogViewerEntry[];
  readonly omitted: boolean;
}

function normalizeOutput(output: readonly ProcessViewOutput[]): NormalizedProcessOutput {
  const items: ProcessOutputItem[] = [];
  for (let index = 0; index < output.length; index += 1) {
    const value = output[index];
    if (typeof value === "string") {
      items.push({
        index,
        entry: { id: `process-output-${String(index)}`, message: value, level: "info" },
      });
    } else if (isOutputChunk(value)) {
      items.push({ chunk: value, index });
    } else if (value !== undefined) {
      items.push({ entry: value, index });
    }
  }
  return normalizeOutputItems(items);
}

interface ProcessOutputItem {
  readonly chunk?: ProcessSessionOutputChunk;
  readonly entry?: LogViewerEntry;
  readonly index: number;
}

interface RetainedProcessOutputItem {
  readonly bytes?: Uint8Array;
  readonly item: ProcessOutputItem;
  omittedPrefix?: boolean;
}

function normalizeOutputItems(items: readonly ProcessOutputItem[]): NormalizedProcessOutput {
  const retained: RetainedProcessOutputItem[] = [];
  const omittedStreams = new Set<string>();
  let bytes = 0;
  let omitted = false;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) {
      omitted = true;
      continue;
    }
    const chunk = item.chunk;
    if (chunk === undefined) {
      if (retained.length >= MAX_PROCESS_VIEW_OUTPUT_CHUNKS) {
        omitted = true;
        continue;
      }
      retained.push({ item });
      continue;
    }
    if (!isOutputChunk(chunk)) {
      omitted = true;
      continue;
    }
    const available = chunk.bytes.byteLength;
    if (available === 0) continue;
    if (
      retained.length >= MAX_PROCESS_VIEW_OUTPUT_CHUNKS ||
      bytes >= MAX_PROCESS_VIEW_OUTPUT_BYTES
    ) {
      omittedStreams.add(`${chunk.generation.toString(10)}:${chunk.stream}`);
      omitted = true;
      continue;
    }
    const remaining = MAX_PROCESS_VIEW_OUTPUT_BYTES - bytes;
    const bounded =
      available > remaining ? utf8Suffix(chunk.bytes, available - remaining) : chunk.bytes;
    if (bounded.byteLength < available) omitted = true;
    const retainedItem: RetainedProcessOutputItem = {
      bytes: bounded,
      item,
      omittedPrefix: available > remaining,
    };
    retained.push(retainedItem);
    bytes += bounded.byteLength;
  }
  retained.reverse();
  const entries: LogViewerEntry[] = [];
  const sourceIndices: number[] = [];
  const decoders = new Map<string, TextDecoder>();
  const lastChunkByStream = new Map<string, readonly [ProcessSessionOutputChunk, number]>();
  const discardingStreams = new Set<string>();
  for (const item of retained) {
    const entry = item.item.entry;
    if (entry !== undefined) {
      entries.push(entry);
      sourceIndices.push(item.item.index);
      continue;
    }
    const chunk = item.item.chunk;
    if (chunk === undefined || item.bytes === undefined) continue;
    const streamKey = `${chunk.generation.toString(10)}:${chunk.stream}`;
    if (item.omittedPrefix || (omittedStreams.has(streamKey) && !decoders.has(streamKey)))
      discardingStreams.add(streamKey);
    const discarding = discardingStreams.has(streamKey);
    if (discarding) decoders.delete(streamKey);
    const decodedOutput = discarding ? utf8Suffix(item.bytes, 0) : item.bytes;
    if (decodedOutput.byteLength === 0) continue;
    discardingStreams.delete(streamKey);
    const decoder = decoders.get(streamKey) ?? new TextDecoder();
    decoders.set(streamKey, decoder);
    lastChunkByStream.set(streamKey, [chunk, item.item.index]);
    const text = decoder.decode(decodedOutput, { stream: true });
    if (text.length === 0) continue;
    entries.push(outputChunkEntry(chunk, item.item.index, text));
    sourceIndices.push(item.item.index);
  }
  for (const [streamKey, decoder] of decoders) {
    const tail = decoder.decode();
    if (tail.length === 0) continue;
    const lastChunk = lastChunkByStream.get(streamKey);
    if (lastChunk === undefined) continue;
    const [chunk, index] = lastChunk;
    const id = outputChunkId(chunk, index);
    const existing = entries.findIndex(
      (entry, entryIndex) => sourceIndices[entryIndex] === index && entry.id === id,
    );
    if (existing >= 0) {
      const entry = entries[existing];
      if (entry !== undefined)
        entries[existing] = { ...entry, message: `${entry.message ?? ""}${tail}` };
      continue;
    }
    const insertion = sourceIndices.findIndex((sourceIndex) => sourceIndex > index);
    const position = insertion < 0 ? entries.length : insertion;
    entries.splice(position, 0, outputChunkEntry(chunk, index, tail));
    sourceIndices.splice(position, 0, index);
  }
  return Object.freeze({ entries: Object.freeze(entries), omitted });
}

function utf8Suffix(bytes: Uint8Array, start: number): Uint8Array {
  while (bytes[start] >= 0x80 && bytes[start] <= 0xbf) start += 1;
  return bytes.slice(start);
}

function outputChunkEntry(
  chunk: ProcessSessionOutputChunk,
  index: number,
  text: string,
): LogViewerEntry {
  return {
    id: outputChunkId(chunk, index),
    message: text,
    level: chunk.stream === "stderr" ? "error" : "info",
    stream: chunk.stream,
  };
}

function isOutputChunk(value: ProcessViewOutput): value is ProcessSessionOutputChunk {
  return (
    typeof value === "object" &&
    value !== null &&
    "generation" in value &&
    typeof value.generation === "bigint" &&
    "stream" in value &&
    (value.stream === "stdout" || value.stream === "stderr") &&
    "bytes" in value &&
    value.bytes instanceof Uint8Array
  );
}

function outputChunkId(chunk: ProcessSessionOutputChunk, index: number): string {
  return `process-output:${chunk.generation.toString(10)}:${chunk.stream}:${String(index)}`;
}

function resolveProcessStatus(
  snapshot: ProcessSessionSnapshot | undefined,
  requested: ProcessViewStatus | undefined,
): ProcessViewStatus {
  if (requested !== undefined) return requested;
  if (snapshot === undefined) return "idle";
  if (snapshot.stopReason === "restart") return "restarting";
  if (snapshot.stopReason === "cancelled" && snapshot.state !== "running") return "cancelled";
  if (snapshot.state === "stopping") {
    if (snapshot.stopReason === "cancelled") return "cancelled";
    if (snapshot.stopReason === "failed") return "failed";
    if (snapshot.stopReason === "close") return "closed";
  }
  return snapshot.state;
}

const resolveOutputStatus = (
  processStatus: ProcessViewStatus,
  outputCount: number,
): "error" | "loading" | "ready" =>
  processStatus === "starting" || processStatus === "restarting"
    ? "loading"
    : processStatus === "failed" && outputCount === 0
      ? "error"
      : "ready";

function outputEmptyLabel(status: ProcessViewStatus, supplied: string | undefined): string {
  if (supplied !== undefined)
    return boundedText(supplied, MAX_PROCESS_VIEW_STATUS_LENGTH, "no process output");
  switch (status) {
    case "cancelled":
      return "process cancelled before output";
    case "closed":
      return "process closed without output";
    case "exited":
      return "process exited without output";
    case "failed":
      return "process failed without output";
    case "idle":
    case "starting":
    case "stopping":
    case "running":
    case "restarting":
      return "no process output";
  }
}

function outputLoadingLabel(status: ProcessViewStatus, supplied: string | undefined): string {
  if (supplied !== undefined)
    return boundedText(supplied, MAX_PROCESS_VIEW_STATUS_LENGTH, "starting process...");
  return status === "restarting" ? "restarting process..." : "starting process...";
}

function outputErrorLabel(
  snapshot: ProcessSessionSnapshot | undefined,
  supplied: string | undefined,
): string {
  if (supplied !== undefined)
    return boundedText(supplied, MAX_PROCESS_VIEW_STATUS_LENGTH, "process unavailable");
  const code = snapshot?.error?.code;
  return code === undefined ? "process failed" : `process failed: ${code}`;
}

function processSummary(
  processStatus: ProcessViewStatus,
  snapshot: ProcessSessionSnapshot | undefined,
): string {
  const parts = [`status: ${processStatus}`];
  if (snapshot === undefined) return parts[0];
  if (snapshot.generation > 0n) parts.push(`generation ${snapshot.generation.toString(10)}`);
  if (snapshot.outputBytes > 0) parts.push(`${String(snapshot.outputBytes)} output bytes`);
  if (snapshot.exit !== null) {
    parts.push(
      snapshot.exit.signal === null
        ? `exit ${snapshot.exit.code === null ? "unknown" : String(snapshot.exit.code)}`
        : `signal ${snapshot.exit.signal}`,
    );
  }
  if (snapshot.error !== null) parts.push(`error ${snapshot.error.code}`);
  return parts.join(" · ");
}

function processSemantics(
  source: UISemantics | undefined,
  label: string,
  processStatus: ProcessViewStatus,
  summary: string,
): UISemantics {
  return {
    ...source,
    role: "region",
    name: source?.name ?? label,
    value: source?.value ?? processStatus,
    description: source?.description ?? summary,
  };
}

function statusDescription(snapshot: ProcessSessionSnapshot | undefined): string | undefined {
  if (snapshot?.error !== null && snapshot?.error !== undefined) {
    return `error: ${snapshot.error.code}`;
  }
  if (snapshot?.exit !== null && snapshot?.exit !== undefined) {
    return snapshot.exit.signal === null
      ? `exit code ${snapshot.exit.code === null ? "unknown" : String(snapshot.exit.code)}`
      : `signal ${snapshot.exit.signal}`;
  }
  return undefined;
}

const statusTone = (status: ProcessViewStatus, noColor: boolean): TextProps["tone"] =>
  noColor
    ? "default"
    : status === "running" || status === "exited"
      ? "success"
      : status === "failed"
        ? "danger"
        : status === "starting" || status === "restarting"
          ? "accent"
          : "muted";

const liveForStatus = (status: ProcessViewStatus): UISemantics["live"] =>
  status === "failed" ? "assertive" : status === "running" ? "polite" : "off";

function controlBindings(
  commandId: string,
  title: string,
  disabled: boolean,
  keys: readonly string[],
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title,
      disabled,
      keyboardRoutes: Object.freeze(
        keys.map((key) => Object.freeze({ keys: Object.freeze([key]) })),
      ),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
  ]);
}

const boundedCommandId = (value: string, fallback: string): string =>
  boundedText(value, 128, fallback).replace(/[\r\n]+/gu, "_");

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const normalized = (value ?? fallback).replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return normalized.length <= maximum ? normalized : boundedGraphemePrefix(normalized, maximum);
}
