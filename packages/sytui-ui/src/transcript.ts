import type { CatalogueComponent } from "./component-types.ts";
import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import {
  MAX_TRANSCRIPT_ENTRIES,
  MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH,
  MAX_TRANSCRIPT_MATERIALIZED,
  type SelectionController,
  type TranscriptController,
  type TranscriptEntry,
  type VirtualizationSnapshot,
} from "@sytui/controllers";
import { Image } from "./media.ts";
import { RichText, type RichTextRun } from "./rich-text.ts";
import {
  actionBindings,
  canonicalIdentifier,
  collectionActionId,
  cleanProps,
  scopedNodeId,
  scopedView,
} from "./component-utils.ts";
import { fraction, mergeInteraction, mergeLayout, withSelection } from "./component-helpers.ts";
import { Text } from "./controls.ts";
import { FailureState, LoadingState, EmptyState } from "./states.ts";
import { CodeBlock, Markdown } from "./markdown.ts";
import { Diff } from "./diff.ts";
import { ScrollArea, type ScrollAreaProps } from "./scroll-area.ts";
import { withResponsiveColumns } from "./responsive.ts";
import {
  authorLabel,
  boundedRecords,
  isGroupStart,
  isTranscriptId,
  isTranscriptSelected,
  normalizeRecords,
  normalizeSearch,
  recordLabel,
  recordRole,
  recordText,
  resolveTranscriptSelection,
  searchRecords,
  toLegacyRecord,
  type ResolvedTranscriptSelection,
  type TranscriptAttachment,
  type TranscriptAttachmentRenderer,
  type TranscriptGroupBy,
  type TranscriptRecord,
  type TranscriptRecordRenderContext,
  type TranscriptRecordRenderer,
  type TranscriptRecordWithIdentity,
  type TranscriptSelection,
  type TranscriptSearchSpec,
} from "./transcript-model.ts";

export const DEFAULT_TRANSCRIPT_MATERIALIZED = 128;
export const MAX_TRANSCRIPT_LABEL_LENGTH = 4_096;
export const MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH = 4_096;
export const TRANSCRIPT_TRUNCATION_MARKER = "transcript: older entries omitted";
const TRANSCRIPT_ENTRY_TRUNCATION_MARKER = "transcript: entry content truncated";
export const MAX_TRANSCRIPT_RENDERED_RECORDS = 512;
const MAX_TRANSCRIPT_TIMESTAMP_LENGTH = 256;
const MAX_TRANSCRIPT_STATUS_LENGTH = 256;
export { MAX_TRANSCRIPT_SEARCH_LENGTH } from "./transcript-model.ts";

export type TranscriptStatus = "error" | "loading" | "ready";

export type {
  TranscriptAttachment,
  TranscriptAttachmentRenderer,
  TranscriptAuthor,
  TranscriptGroupBy,
  TranscriptRecord,
  TranscriptRecordRenderContext,
  TranscriptRecordRenderer,
  TranscriptRecordStatus,
  TranscriptSelection,
} from "./transcript-model.ts";

export interface TranscriptProps extends UICommonProps {
  readonly entries?: readonly TranscriptEntry[];
  /** Generic record spelling; when supplied it takes precedence over entries. */
  readonly records?: readonly TranscriptRecord[];
  readonly controller?: TranscriptController;
  /** Rust-applied geometry for the transcript's measured scroll viewport. */
  readonly measuredScroll?: ScrollAreaProps["measuredScroll"];
  readonly label?: string;
  /** Maximum rows projected into the UI tree for one render. */
  readonly maxMaterialized?: number;
  /** Logical row offset used while follow-tail is disabled. */
  readonly offset?: number;
  readonly followTail?: boolean;
  readonly status?: TranscriptStatus;
  readonly message?: string;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  /** Terminal width used to apply the shared live viewport policy. */
  readonly columns?: number;
  /** Literal bounded search applied before the visible window is materialized. */
  readonly search?: string;
  /** Alias for search, useful when sharing a query control with other surfaces. */
  readonly query?: string;
  readonly caseSensitive?: boolean;
  readonly selection?: TranscriptSelection | SelectionController;
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
  readonly selectionAnchorId?: UIKey | null;
  /** Enables stable select actions for rows; application code owns dispatch. */
  readonly selectable?: boolean;
  readonly navigation?: boolean;
  readonly renderRecord?: TranscriptRecordRenderer;
  readonly renderAttachment?: TranscriptAttachmentRenderer;
  /** Override adjacent-author grouping while keeping source order unchanged. */
  readonly groupBy?: TranscriptGroupBy;
}

/**
 * A semantic log surface that materializes only a bounded window of keyed
 * entries. Applications own scrolling state through TranscriptController.
 */
export const Transcript: CatalogueComponent<TranscriptProps> = (
  props: TranscriptProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Transcript(resolvedProps));
  }
  return renderTranscript(props);
};

function renderTranscript(props: TranscriptProps): UIElement {
  const {
    children,
    entries: suppliedEntries,
    records: suppliedRecords,
    controller,
    measuredScroll,
    label = "transcript",
    maxMaterialized = DEFAULT_TRANSCRIPT_MATERIALIZED,
    offset = 0,
    followTail: requestedFollowTail,
    status: requestedStatus,
    message,
    emptyLabel = "no messages",
    loadingLabel = "loading messages...",
    errorLabel = "messages unavailable",
    search: requestedSearch,
    query,
    caseSensitive = false,
    selection,
    activeId,
    focusedId,
    selectedId,
    selectedIds,
    selectionAnchorId,
    selectable = false,
    navigation = false,
    renderRecord,
    renderAttachment,
    groupBy,
    columns: _columns,
    ...rest
  } = props;
  const limit = boundedMaterialized(maxMaterialized);
  const snapshot = controller?.snapshot;
  const sourceRecords = sourceRecordsFor(snapshot?.entries, suppliedEntries, suppliedRecords);
  const normalized = normalizeRecords(sourceRecords, MAX_TRANSCRIPT_ENTRIES);
  const searchSpec = normalizeSearch(requestedSearch ?? query, caseSensitive);
  const searched = searchRecords(normalized.records, searchSpec);
  const bounded = boundedRecords(
    searched.records,
    searchSpec.value.length === 0 ? normalized.omitted : 0,
  );
  const records = bounded.records;
  const overflowed =
    hasOverflow(bounded.overflowed, snapshot?.trimmed) ||
    searched.truncated ||
    searchSpec.truncated;
  const requestedTail = requestedFollowTail ?? snapshot?.followTail ?? true;
  const receipt = overflowReceipt(overflowed, bounded.omitted, snapshot?.trimmed);
  const windowLimit = materializedLimit(limit, receipt);
  const window = transcriptWindow(
    records,
    windowLimit,
    offset,
    requestedTail,
    measuredScroll,
    rest.id,
  );
  const resolvedSelection = resolveTranscriptSelection(selection, {
    activeId,
    focusedId,
    selectedId,
    selectedIds,
    selectionAnchorId,
  });
  const status = resolveStatus(requestedStatus);
  const stateChild = transcriptState(
    status,
    records.length,
    message,
    emptyLabel,
    loadingLabel,
    errorLabel,
    searchSpec.value.length > 0,
  );
  const content = transcriptContent(
    stateChild,
    receipt,
    window.entries,
    rest.id,
    suppliedRecords === undefined,
    resolvedSelection,
    searchSpec.value,
    selectable,
    navigation,
    renderRecord,
    renderAttachment,
    groupBy,
  );
  const value = transcriptValue(sourceRecords.length, records.length, searchSpec);
  const { id: viewportId, ...rootProps } = rest;
  return NativeView(
    cleanProps({
      ...rootProps,
      children: ScrollArea({
        ...(viewportId === undefined ? {} : { id: viewportId }),
        children: children === undefined ? content : [...content, children],
        label: `${label} scroll area`,
        ...(measuredScroll === undefined ? {} : { measuredScroll }),
        style: rest.style,
      }),
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: transcriptSemantics(
        rest.semantics,
        label,
        value,
        status,
        window.followTail,
        overflowed,
        searchSpec,
      ),
    }),
  );
}

function measuredTranscriptScroll(
  measuredScroll: ScrollAreaProps["measuredScroll"],
  id: UICommonProps["id"],
): VirtualizationSnapshot | undefined {
  if (measuredScroll === undefined) return undefined;
  const ownerNode =
    typeof id === "string" || typeof id === "number" || typeof id === "bigint"
      ? String(id)
      : undefined;
  if (ownerNode === undefined || ownerNode !== measuredScroll.target.node) return undefined;
  const measured = measuredScroll.controller.syncMeasuredCommit(
    measuredScroll.commit,
    measuredScroll.target,
    ownerNode,
  );
  return measured.ok ? measured.value : undefined;
}

function resolveTranscriptFollowTail(
  requestedTail: boolean,
  measuredScroll: ScrollAreaProps["measuredScroll"],
  measured: VirtualizationSnapshot | undefined,
): boolean {
  return (
    requestedTail &&
    (measuredScroll === undefined ||
      (measured !== undefined && measured.offset === measured.maxOffset))
  );
}

function transcriptWindow(
  records: readonly TranscriptRecordWithIdentity[],
  limit: number,
  offset: number,
  requestedTail: boolean,
  measuredScroll: ScrollAreaProps["measuredScroll"],
  ownerId: UICommonProps["id"],
) {
  const measured = measuredTranscriptScroll(measuredScroll, ownerId);
  const followTail = resolveTranscriptFollowTail(requestedTail, measuredScroll, measured);
  // Rust keeps this child visible while the bounded UI window moves around its record.
  const window = materialize(
    records,
    limit,
    offset,
    followTail,
    measured?.visibleChildAnchor?.child.node,
    ownerId,
  );
  return { entries: window.entries, followTail };
}

function transcriptValue(
  logicalCount: number,
  recordCount: number,
  search: TranscriptSearchSpec,
): string {
  return search.value.length === 0
    ? `${String(logicalCount)} ${logicalCount === 1 ? "entry" : "entries"}`
    : `${String(recordCount)} matching ${recordCount === 1 ? "entry" : "entries"}`;
}

function sourceRecordsFor(
  controllerEntries: readonly TranscriptEntry[] | undefined,
  suppliedEntries: readonly TranscriptEntry[] | undefined,
  suppliedRecords: readonly TranscriptRecord[] | undefined,
): readonly TranscriptRecord[] {
  if (suppliedRecords !== undefined) return suppliedRecords;
  return (controllerEntries ?? suppliedEntries ?? []).map(toLegacyRecord);
}

function transcriptEntry(
  entry: TranscriptRecordWithIdentity,
  ownerId: UICommonProps["id"],
  index: number,
  legacy: boolean,
  selection: ResolvedTranscriptSelection | undefined,
  query: string,
  selectable: boolean,
  navigation: boolean,
  renderRecord: TranscriptRecordRenderer | undefined,
  renderAttachment: TranscriptAttachmentRenderer | undefined,
  groupStart: boolean,
): UIElement {
  const record = entry.record;
  const label = boundedPreview(recordLabel(record) || "message");
  const selected = isTranscriptSelected(record, selection, entry.identity);
  const active = isTranscriptId(entry.identity, selection?.activeId);
  const focused = isTranscriptId(entry.identity, selection?.focusedId);
  const anchor = isTranscriptId(entry.identity, selection?.selectionAnchorId);
  const context: TranscriptRecordRenderContext = {
    index,
    selected,
    active,
    focused,
    groupStart,
    query,
  };
  const body =
    renderRecord === undefined
      ? entryContent(record, legacy)
      : asTranscriptChild(renderRecord(record, context));
  const metadata = transcriptMetadata(record, groupStart);
  const attachments = transcriptAttachments(record, ownerId, index, renderAttachment);
  const children: UIChild[] = [...(metadata === undefined ? [] : [metadata]), body, ...attachments];
  const disabled = false;
  const bindings =
    selectable || navigation
      ? [
          ...(selectable
            ? actionBindings(
                "transcript.select",
                `select ${label}`,
                disabled,
                ["Enter", " "],
                collectionActionId(ownerId, "list-item", entry.nodeIdentity, index),
              )
            : []),
          ...(navigation && active
            ? [
                ...actionBindings("selection.previous", `previous ${label}`, disabled, [
                  "ArrowUp",
                  "k",
                ]),
                ...actionBindings("selection.next", `next ${label}`, disabled, ["ArrowDown", "j"]),
              ]
            : []),
        ]
      : undefined;
  return scopedView(
    {
      children,
      label,
      style: mergeInteraction(entryStyle(), {
        disabled,
        focusable: selectable && (focused || active),
      }),
      ...(bindings === undefined ? {} : { bindings }),
      semantics: {
        role: "listitem",
        ...withSelection(
          {
            name: label,
            value: boundedPreview(recordText(record)),
            ...(active || anchor
              ? { description: active ? "active transcript record" : "selection anchor" }
              : {}),
          },
          selected,
          disabled,
        ),
      },
    },
    ownerId,
    "transcript-entry",
    entry.nodeIdentity,
    index,
  );
}

function entryContent(entry: TranscriptRecord, legacy: boolean): UIElement {
  const source = recordText(entry);
  const content = boundedEntryContent(source);
  const richText = entry.richText ?? entry.spans;
  if (richText !== undefined) {
    return RichText({
      spans: richText,
      label: `${recordRole(entry) ?? "message"} content`,
      selectable: true,
    });
  }
  if (entry.kind === "code") {
    return CodeBlock({
      code: content.value,
      language: entry.language,
      truncated: content.truncated,
    });
  }
  if (entry.kind === "diff")
    return Diff({ source: content.value, label: `${recordRole(entry) ?? "message"} diff` });
  if (entry.kind === "plain" || !legacy) {
    return Text({
      text: content.value,
      ...(content.truncated
        ? {
            semantics: {
              role: "status" as const,
              name: "transcript entry truncation",
              value: TRANSCRIPT_ENTRY_TRUNCATION_MARKER,
              live: "polite" as const,
            },
          }
        : {}),
    });
  }
  return Markdown({
    source: content.value,
    label: `${recordRole(entry) ?? "message"} content`,
    ...(content.truncated
      ? { semantics: { role: "document" as const, live: "polite" as const } }
      : {}),
  });
}

function transcriptMetadata(record: TranscriptRecord, groupStart: boolean): UIElement | undefined {
  const author = authorLabel(record.author);
  const runs: RichTextRun[] = [];
  if (groupStart && author !== undefined && author.length > 0) {
    runs.push({ text: boundedText(author, MAX_TRANSCRIPT_LABEL_LENGTH, "message"), strong: true });
  }
  if (record.timestamp !== undefined) {
    if (runs.length > 0) runs.push({ text: " · ", tone: "muted" });
    runs.push({
      text: boundedText(String(record.timestamp), MAX_TRANSCRIPT_TIMESTAMP_LENGTH, ""),
      tone: "muted",
    });
  }
  if (record.status !== undefined && record.status.length > 0) {
    if (runs.length > 0) runs.push({ text: " · ", tone: "muted" });
    runs.push({
      text: boundedText(record.status, MAX_TRANSCRIPT_STATUS_LENGTH, ""),
      tone: statusTone(record.status),
    });
  }
  return runs.length === 0
    ? undefined
    : RichText({
        spans: runs,
        label: `${author ?? "message"} metadata`,
        selectable: false,
      });
}

function statusTone(status: string): RichTextRun["tone"] {
  switch (status.toLowerCase()) {
    case "failed":
    case "error":
      return "danger";
    case "completed":
    case "complete":
    case "success":
      return "success";
    case "running":
    case "pending":
    case "queued":
      return "accent";
    case "cancelled":
      return "muted";
    default:
      return "default";
  }
}

function transcriptAttachments(
  record: TranscriptRecord,
  ownerId: UICommonProps["id"],
  recordIndex: number,
  renderAttachment: TranscriptAttachmentRenderer | undefined,
): readonly UIChild[] {
  const attachments = [...(record.attachments ?? []), ...(record.media ?? [])];
  return attachments.slice(0, MAX_TRANSCRIPT_MATERIALIZED).map((attachment, index) => {
    const child =
      renderAttachment === undefined
        ? transcriptMedia(attachment)
        : renderAttachment(attachment, record, index);
    return scopedView(
      {
        children: asTranscriptChild(child),
        label: boundedPreview(attachment.label ?? attachment.alt),
        semantics: { role: "group", name: boundedPreview(attachment.label ?? attachment.alt) },
      },
      ownerId,
      "transcript-attachment",
      attachment.id ?? `${String(record.id ?? recordIndex)}:${String(index)}`,
      index,
    );
  });
}

function transcriptMedia(attachment: TranscriptAttachment): UIElement {
  const { id: _id, label: _label, ...props } = attachment;
  return Image(props);
}

function asTranscriptChild(child: UIChild): UIElement {
  if (isTranscriptElement(child)) return child;
  if (typeof child === "string" || typeof child === "number" || typeof child === "bigint") {
    return Text({ text: String(child) });
  }
  return Text({ text: "" });
}

function isTranscriptElement(child: UIChild): child is UIElement {
  return child !== null && typeof child === "object" && !Array.isArray(child) && "kind" in child;
}

function hasOverflow(surfaceOverflow: boolean, trimmed: number | undefined): boolean {
  if (surfaceOverflow) return true;
  return trimmed !== undefined && trimmed > 0;
}

function overflowReceipt(
  overflowed: boolean,
  omitted: number,
  trimmed: number | undefined,
): UIElement | undefined {
  return overflowed ? truncationReceipt(omitted, trimmed) : undefined;
}

function materializedLimit(limit: number, receipt: UIElement | undefined): number {
  return receipt === undefined ? limit : Math.max(0, limit - 1);
}

function transcriptState(
  status: TranscriptStatus,
  entryCount: number,
  message: string | undefined,
  emptyLabel: string,
  loadingLabel: string,
  errorLabel: string,
  searching: boolean,
): UIElement | undefined {
  if (status === "loading")
    return LoadingState({ message: boundedMessage(message ?? loadingLabel) });
  if (status === "error") return FailureState({ message: boundedMessage(message ?? errorLabel) });
  if (entryCount === 0) {
    return EmptyState({
      message: boundedMessage(message ?? (searching ? "no matching messages" : emptyLabel)),
    });
  }
  return undefined;
}

function transcriptContent(
  state: UIElement | undefined,
  receipt: UIElement | undefined,
  entries: readonly TranscriptRecordWithIdentity[],
  ownerId: UICommonProps["id"],
  legacy: boolean,
  selection: ResolvedTranscriptSelection | undefined,
  query: string,
  selectable: boolean,
  navigation: boolean,
  renderRecord: TranscriptRecordRenderer | undefined,
  renderAttachment: TranscriptAttachmentRenderer | undefined,
  groupBy: TranscriptProps["groupBy"],
): readonly UIElement[] {
  if (state !== undefined) return [state];
  const entryChildren = entries.map((entry, index) =>
    transcriptEntry(
      entry,
      ownerId,
      index,
      legacy,
      selection,
      query,
      selectable,
      navigation,
      renderRecord,
      renderAttachment,
      isGroupStart(entries, index, groupBy),
    ),
  );
  return receipt === undefined ? entryChildren : [receipt, ...entryChildren];
}

function truncationReceipt(omitted: number, trimmed: number | undefined): UIElement {
  const count = Math.max(omitted, trimmed ?? 0);
  const text =
    count > 0 ? `${TRANSCRIPT_TRUNCATION_MARKER} (${String(count)})` : TRANSCRIPT_TRUNCATION_MARKER;
  return Text({
    text,
    tone: "muted",
    semantics: {
      role: "status",
      name: "transcript truncation",
      value: text,
      live: "polite",
    },
  });
}

function materialize(
  entries: readonly TranscriptRecordWithIdentity[],
  limit: number,
  offset: number,
  followTail: boolean,
  anchorNode: string | undefined,
  ownerId: UICommonProps["id"],
): {
  readonly entries: readonly TranscriptRecordWithIdentity[];
  readonly end: number;
  readonly start: number;
} {
  const total = entries.length;
  const requestedOffset = boundedOffset(offset, total);
  const maximumStart = Math.max(0, total - limit);
  const anchorIndex =
    anchorNode === undefined
      ? -1
      : entries.findIndex(
          (entry) => transcriptRecordNode(ownerId, entry.nodeIdentity) === anchorNode,
        );
  const start = followTail
    ? maximumStart
    : anchorIndex >= 0
      ? Math.min(Math.max(0, anchorIndex - Math.floor((limit - 1) / 2)), maximumStart)
      : Math.min(Math.max(0, requestedOffset), maximumStart);
  const end = Math.min(total, start + limit);
  return { entries: entries.slice(start, end), end, start };
}

function transcriptRecordNode(
  ownerId: UICommonProps["id"],
  nodeIdentity: string,
): string | undefined {
  const id = scopedNodeId(ownerId, "transcript-entry", nodeIdentity, 0);
  return id === undefined ? undefined : canonicalIdentifier(String(id));
}

function boundedOffset(value: number, total: number): number {
  if (Number.isNaN(value) || value === Number.NEGATIVE_INFINITY) return 0;
  if (value === Number.POSITIVE_INFINITY) return total;
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(value);
}

function resolveStatus(status: TranscriptStatus | undefined): TranscriptStatus {
  return status ?? "ready";
}

function transcriptSemantics(
  source: UISemantics | undefined,
  label: string,
  value: string,
  status: TranscriptStatus,
  followTail: boolean,
  overflowed: boolean,
  search: TranscriptSearchSpec,
): UISemantics {
  const position = followTail ? "following tail" : "scroll position retained";
  const searchDescription =
    search.value.length === 0
      ? undefined
      : `${search.truncated ? "search query truncated; " : ""}searching for ${search.value}`;
  return {
    ...source,
    role: "log",
    name: source?.name ?? label,
    value: source?.value ?? value,
    live: source?.live ?? (status === "error" ? "assertive" : "polite"),
    description:
      source?.description ??
      [
        ...(searchDescription === undefined ? [] : [searchDescription]),
        position,
        ...(overflowed ? ["older entries omitted"] : []),
      ].join("; "),
  };
}

function entryStyle(): UIStyle {
  return mergeLayout(undefined, {
    direction: "column",
    width: fraction(1),
    overflow: "clip",
  });
}

function boundedMaterialized(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TRANSCRIPT_MATERIALIZED;
  return Math.max(
    1,
    Math.min(MAX_TRANSCRIPT_MATERIALIZED, MAX_TRANSCRIPT_RENDERED_RECORDS, Math.floor(value)),
  );
}

function boundedMessage(value: string): string {
  if (value.length <= MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH) return value;
  const result = value.slice(0, MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const source = value.length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const result = source.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedEntryContent(value: string): {
  readonly truncated: boolean;
  readonly value: string;
} {
  const bounded = boundedMessage(value);
  return bounded.length === value.length
    ? { truncated: false, value: bounded }
    : { truncated: true, value: `${bounded}\n${TRANSCRIPT_ENTRY_TRUNCATION_MARKER}` };
}

function boundedPreview(value: string): string {
  const bounded = boundedMessage(value);
  if (bounded.length <= MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH) return bounded;
  const result = bounded.slice(0, MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

export type {
  TranscriptEntry,
  TranscriptEntryKind,
  TranscriptKey,
  TranscriptRole,
} from "@sytui/controllers";
