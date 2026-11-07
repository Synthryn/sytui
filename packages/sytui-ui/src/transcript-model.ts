import type { UIChild, UIKey } from "@sytui/jsx";
import type {
  SelectionController,
  TranscriptEntry,
  TranscriptEntryKind,
  TranscriptKey,
} from "@sytui/controllers";
import type { ImageProps } from "./media.ts";
import { MAX_RICH_TEXT_LENGTH, MAX_RICH_TEXT_RUNS, type RichTextRun } from "./rich-text.ts";

export type TranscriptAuthor =
  | string
  | Readonly<{
      readonly id?: TranscriptKey;
      readonly label?: string;
      readonly name?: string;
    }>;

export type TranscriptAttachment = Omit<ImageProps, "children" | "id"> & {
  readonly id?: TranscriptKey;
  readonly label?: string;
};

export type TranscriptRecordStatus = string;

export interface TranscriptRecord {
  readonly id?: TranscriptKey;
  readonly content?: string;
  readonly text?: string;
  readonly message?: string;
  readonly kind?: TranscriptEntryKind;
  readonly language?: string;
  readonly richText?: readonly RichTextRun[];
  readonly spans?: readonly RichTextRun[];
  readonly author?: TranscriptAuthor;
  readonly timestamp?: string | number;
  readonly status?: TranscriptRecordStatus;
  readonly attachments?: readonly TranscriptAttachment[];
  readonly media?: readonly TranscriptAttachment[];
  readonly group?: TranscriptKey;
}

export interface TranscriptSelection {
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
  readonly selectionAnchorId?: UIKey | null;
}

export interface TranscriptRecordRenderContext {
  readonly index: number;
  readonly selected: boolean;
  readonly active: boolean;
  readonly focused: boolean;
  readonly groupStart: boolean;
  readonly query: string;
}

export type TranscriptRecordRenderer = (
  record: TranscriptRecord,
  context: TranscriptRecordRenderContext,
) => UIChild;

export type TranscriptAttachmentRenderer = (
  attachment: TranscriptAttachment,
  record: TranscriptRecord,
  index: number,
) => UIChild;

export type TranscriptGroupBy =
  | "author"
  | "status"
  | "timestamp"
  | ((record: TranscriptRecord) => TranscriptKey | null | undefined);

export interface TranscriptRecordWithIdentity {
  readonly record: TranscriptRecord;
  readonly identity: TranscriptKey;
  /** Type-tagged identity used only for collision-free scene node keys. */
  readonly nodeIdentity: string;
  /** Position in the caller's complete source before tail admission. */
  readonly sourceIndex: number;
}

export interface NormalizedTranscriptRecords {
  readonly records: readonly TranscriptRecordWithIdentity[];
  readonly omitted: number;
}

export interface ResolvedTranscriptSelection {
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds: readonly UIKey[];
  readonly selectionAnchorId?: UIKey | null;
}

export interface TranscriptSearchSpec {
  readonly value: string;
  readonly folded: string;
  readonly caseSensitive: boolean;
  readonly truncated: boolean;
}

export interface SearchedTranscriptRecords {
  readonly records: readonly TranscriptRecordWithIdentity[];
  readonly truncated: boolean;
}

export interface BoundedTranscriptRecords {
  readonly records: readonly TranscriptRecordWithIdentity[];
  readonly omitted: number;
  readonly overflowed: boolean;
}

export const MAX_TRANSCRIPT_SEARCH_LENGTH = 4_096;
export const MAX_TRANSCRIPT_SURFACE_BYTES = 16 * 1024 * 1024;

export function toLegacyRecord(entry: TranscriptEntry): TranscriptRecord {
  return {
    id: entry.id,
    content: entry.content,
    ...(entry.kind === undefined ? {} : { kind: entry.kind }),
    ...(entry.language === undefined ? {} : { language: entry.language }),
    ...(entry.label === undefined ? {} : { author: entry.label }),
    ...(entry.label !== undefined || entry.role === undefined ? {} : { author: entry.role }),
  };
}

export function normalizeRecords(
  records: readonly TranscriptRecord[],
  maximum: number,
): NormalizedTranscriptRecords {
  if (!isRecordArray(records)) throw new TypeError("transcript records must be an array");
  const seen = new Map<string, number>();
  const normalized: TranscriptRecordWithIdentity[] = [];
  const start = Math.max(0, records.length - maximum);
  for (let index = start; index < records.length; index += 1) {
    const source = records[index];
    if (source === undefined || source === null || typeof source !== "object") {
      throw new TypeError(`transcript record ${String(index)} must be an object`);
    }
    const validated = validateRecord(source, index);
    const base = validated.id === undefined ? `transcript-${String(index)}` : validated.id;
    const identityKey = `${typeof base}:${String(base)}`;
    const occurrence = seen.get(identityKey) ?? 0;
    seen.set(identityKey, occurrence + 1);
    const identity = occurrence === 0 ? base : `${String(base)}:${String(occurrence)}`;
    const nodeIdentity =
      validated.id === undefined
        ? `transcript-position:${String(index)}`
        : `transcript-record:${typeof base}:${String(base).length}:${String(base)}:${String(occurrence)}`;
    normalized.push(
      Object.freeze({
        record: Object.freeze({ ...validated }),
        identity,
        nodeIdentity,
        sourceIndex: index,
      }),
    );
  }
  return { records: Object.freeze(normalized), omitted: start };
}

function isRecordArray(value: unknown): value is readonly TranscriptRecord[] {
  return Array.isArray(value);
}

function validateRecord(record: TranscriptRecord, index: number): TranscriptRecord {
  for (const value of [record.content, record.text, record.message]) {
    if (value !== undefined && typeof value !== "string") {
      throw new TypeError(`transcript record ${String(index)} text must be a string`);
    }
  }
  if (
    record.author !== undefined &&
    typeof record.author !== "string" &&
    (record.author === null || typeof record.author !== "object")
  ) {
    throw new TypeError(`transcript record ${String(index)} author must be text or an object`);
  }
  if (
    record.timestamp !== undefined &&
    typeof record.timestamp !== "string" &&
    typeof record.timestamp !== "number"
  ) {
    throw new TypeError(`transcript record ${String(index)} timestamp must be text or a number`);
  }
  if (record.status !== undefined && typeof record.status !== "string") {
    throw new TypeError(`transcript record ${String(index)} status must be text`);
  }
  for (const candidates of [record.attachments, record.media]) {
    if (candidates !== undefined && !Array.isArray(candidates)) {
      throw new TypeError(`transcript record ${String(index)} attachments must be an array`);
    }
  }
  const richText = record.richText;
  const spans = record.spans;
  const runs = richText ?? spans;
  const snapshot = runs === undefined ? undefined : validateRichTextRuns(runs, index);
  const attachments = [...(record.attachments ?? []), ...(record.media ?? [])];
  for (const attachment of attachments) {
    if (
      attachment === null ||
      typeof attachment !== "object" ||
      typeof attachment.alt !== "string" ||
      attachment.bounds === undefined
    ) {
      throw new TypeError(`transcript record ${String(index)} attachment is invalid`);
    }
  }
  if (snapshot === undefined) return record;
  return {
    ...record,
    ...(richText === undefined ? { spans: snapshot } : { richText: snapshot }),
  };
}

function validateRichTextRuns(
  runs: readonly RichTextRun[],
  recordIndex: number,
): readonly RichTextRun[] {
  if (!Array.isArray(runs)) {
    throw new TypeError(`transcript record ${String(recordIndex)} rich text must be an array`);
  }
  if (runs.length > MAX_RICH_TEXT_RUNS) {
    throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_RUNS} runs`);
  }
  let textLength = 0;
  const snapshot: RichTextRun[] = [];
  for (let index = 0; index < runs.length; index += 1) {
    const candidate: unknown = runs[index];
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new TypeError(`RichText run ${String(index)} must be an object`);
    }
    const text: unknown = (candidate as { readonly text?: unknown }).text;
    if (typeof text !== "string") {
      throw new TypeError(`RichText run ${String(index)} must be an object`);
    }
    textLength += text.length;
    if (textLength > MAX_RICH_TEXT_LENGTH) {
      throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_LENGTH} UTF-16 code units`);
    }
    const descriptors = Object.getOwnPropertyDescriptors(candidate);
    descriptors.text = {
      configurable: true,
      enumerable: true,
      value: text,
      writable: true,
    };
    const copied: unknown = Object.defineProperties({}, descriptors);
    if (!isRichTextRunWithText(copied)) {
      throw new TypeError(`RichText run ${String(index)} must be an object`);
    }
    snapshot.push(copied);
  }
  return Object.freeze(snapshot);
}

function isRichTextRunWithText(value: unknown): value is RichTextRun {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { readonly text?: unknown }).text === "string"
  );
}

export function searchRecords(
  records: readonly TranscriptRecordWithIdentity[],
  search: TranscriptSearchSpec,
): SearchedTranscriptRecords {
  if (search.value.length === 0) return { records, truncated: false };
  const retained = records.filter(({ record }) => matchesRecord(record, search));
  return { records: Object.freeze(retained), truncated: false };
}

function matchesRecord(record: TranscriptRecord, search: TranscriptSearchSpec): boolean {
  const value = recordSearchText(record);
  return (search.caseSensitive ? value : value.toLowerCase()).includes(search.folded);
}

function recordSearchText(record: TranscriptRecord): string {
  const attachmentText = [...(record.attachments ?? []), ...(record.media ?? [])]
    .map((attachment) => attachment.alt)
    .join(" ");
  return [
    recordText(record),
    authorLabel(record.author),
    record.timestamp === undefined ? "" : String(record.timestamp),
    record.status ?? "",
    attachmentText,
  ].join(" ");
}

export function normalizeSearch(
  value: string | undefined,
  caseSensitive: boolean,
): TranscriptSearchSpec {
  const source = typeof value === "string" ? value : "";
  const bounded = boundedText(source, MAX_TRANSCRIPT_SEARCH_LENGTH, "");
  return {
    value: bounded,
    folded: caseSensitive ? bounded : bounded.toLowerCase(),
    caseSensitive,
    truncated: bounded.length < source.length,
  };
}

export function recordText(record: TranscriptRecord): string {
  return (
    record.content ??
    record.text ??
    record.message ??
    (record.richText ?? record.spans ?? []).map((run) => run.text).join("")
  );
}

export function recordRole(record: TranscriptRecord): string | undefined {
  return typeof record.author === "string" ? record.author : undefined;
}

export function recordLabel(record: TranscriptRecord): string {
  return authorLabel(record.author) || recordRole(record) || "message";
}

export function authorLabel(author: TranscriptAuthor | undefined): string {
  if (typeof author === "string") return author;
  if (author === undefined) return "";
  return author.label ?? author.name ?? (author.id === undefined ? "" : String(author.id));
}

export function authorKey(author: TranscriptAuthor | undefined): string {
  if (typeof author === "string") return `text:${author}`;
  if (author === undefined) return "";
  return author.id === undefined ? `label:${authorLabel(author)}` : `id:${String(author.id)}`;
}

export function isGroupStart(
  entries: readonly TranscriptRecordWithIdentity[],
  index: number,
  groupBy: TranscriptGroupBy | undefined,
): boolean {
  if (index === 0) return true;
  const current = entries[index];
  const previous = entries[index - 1];
  if (current === undefined || previous === undefined) return true;
  return (
    String(groupValue(current.record, groupBy) ?? "") !==
    String(groupValue(previous.record, groupBy) ?? "")
  );
}

function groupValue(
  record: TranscriptRecord,
  groupBy: TranscriptGroupBy | undefined,
): TranscriptKey | null | undefined {
  if (typeof groupBy === "function") return groupBy(record);
  if (groupBy === "status") return record.status;
  if (groupBy === "timestamp")
    return record.timestamp === undefined ? undefined : String(record.timestamp);
  if (groupBy === "author") return authorKey(record.author);
  return record.group ?? authorKey(record.author);
}

export function boundedRecords(
  records: readonly TranscriptRecordWithIdentity[],
  omitted = 0,
): BoundedTranscriptRecords {
  const start = Math.max(0, records.length - 65_536);
  const candidates = start === 0 ? records : records.slice(start);
  const countOverflowed = omitted > 0 || candidates.length < records.length;
  let bytes = 0;
  const retained: TranscriptRecordWithIdentity[] = [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const entry = candidates[index];
    if (entry === undefined) continue;
    const size = recordByteLength(entry.record);
    if (retained.length > 0 && bytes + size > MAX_TRANSCRIPT_SURFACE_BYTES) break;
    retained.push(entry);
    bytes += size;
  }
  retained.reverse();
  const bounded = retained.length === candidates.length ? candidates : Object.freeze(retained);
  return {
    records: bounded,
    omitted: omitted + records.length - retained.length,
    overflowed: countOverflowed || retained.length < candidates.length,
  };
}

function recordByteLength(record: TranscriptRecord): number {
  let bytes = boundedUtf8ByteLength(recordText(record));
  if (record.id !== undefined) bytes += boundedUtf8ByteLength(String(record.id));
  if (record.kind !== undefined) bytes += boundedUtf8ByteLength(record.kind);
  if (record.author !== undefined) bytes += boundedUtf8ByteLength(authorLabel(record.author));
  if (record.timestamp !== undefined) bytes += boundedUtf8ByteLength(String(record.timestamp));
  if (record.status !== undefined) bytes += boundedUtf8ByteLength(record.status);
  for (const attachment of [...(record.attachments ?? []), ...(record.media ?? [])]) {
    bytes += boundedUtf8ByteLength(attachment.alt);
  }
  return bytes;
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const source = value.length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const result = source.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedUtf8ByteLength(value: string): number {
  const bounded = boundedText(value, 1_000_000, "");
  let bytes = 0;
  for (let index = 0; index < bounded.length; index += 1) {
    const code = bounded.charCodeAt(index);
    const increment =
      code <= 0x7f
        ? 1
        : code <= 0x7ff
          ? 2
          : code >= 0xd800 && code <= 0xdbff && index + 1 < bounded.length
            ? bounded.charCodeAt(index + 1) >= 0xdc00 && bounded.charCodeAt(index + 1) <= 0xdfff
              ? 4
              : 3
            : 3;
    bytes += increment;
    if (increment === 4) index += 1;
  }
  return bytes;
}

export function resolveTranscriptSelection(
  selection: TranscriptSelection | SelectionController | undefined,
  direct: TranscriptSelection,
): ResolvedTranscriptSelection | undefined {
  const state =
    selection === undefined ? undefined : "snapshot" in selection ? selection.snapshot : selection;
  const selectedIds = state?.selectedIds ?? direct.selectedIds ?? [];
  const resolved = {
    activeId: state?.activeId ?? direct.activeId,
    focusedId: state?.focusedId ?? direct.focusedId,
    selectedId: state?.selectedId ?? direct.selectedId,
    selectedIds,
    selectionAnchorId: state?.selectionAnchorId ?? direct.selectionAnchorId,
  };
  return Object.values(resolved).some((value) => value !== undefined) ? resolved : undefined;
}

export function isTranscriptId(
  id: TranscriptKey | undefined,
  target: UIKey | null | undefined,
): boolean {
  return (
    id !== undefined && target !== undefined && target !== null && String(id) === String(target)
  );
}

export function isTranscriptSelected(
  record: TranscriptRecord,
  selection: ResolvedTranscriptSelection | undefined,
  identity: TranscriptKey = record.id ?? "",
): boolean {
  if (selection === undefined) return false;
  const id = identity;
  return (
    selection.selectedIds.some((candidate) => String(candidate) === String(id)) ||
    isTranscriptId(id, selection.selectedId)
  );
}
