import { View as NativeView, type UIChild, type UIElement, type UIKey } from "@sytui/jsx";
import type { ProcessSessionSnapshot, SelectionController } from "@sytui/controllers";

import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import { Text } from "./controls.ts";
import {
  LogViewer,
  type LogViewerEntry,
  type LogViewerFilter,
  type LogViewerSelection,
} from "./log-viewer.ts";
import type { LogViewerController } from "./log-viewer-model.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import { mergeUIClassName } from "./theme.ts";
import { controlsView } from "./process-view-actions.ts";
import {
  type ProcessViewPartStyles,
  type ProcessViewProps,
  type ProcessViewRenderModel,
  type ProcessViewStatus,
  resolveProcessView,
} from "./process-view-model.ts";
import {
  boundedCommandId,
  boundedText,
  MAX_PROCESS_VIEW_LABEL_LENGTH,
  MAX_PROCESS_VIEW_STATUS_LENGTH,
  PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER,
} from "./process-view-validation.ts";
import {
  liveForStatus,
  outputEmptyLabel,
  outputErrorLabel,
  outputLoadingLabel,
  processSemantics,
  statusDescription,
  statusTone,
} from "./process-view-snapshot.ts";

export function renderProcessView(
  props: ProcessViewProps & { readonly columns: number },
): UIElement {
  return processRoot(props, resolveProcessView(props));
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
