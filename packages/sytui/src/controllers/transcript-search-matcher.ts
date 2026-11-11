import {
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerResult,
} from "./shared.ts";
import type { TranscriptEntry, TranscriptKey } from "./transcript.ts";

/** Maximum UTF-16 units accepted in a literal transcript search query. */
export const MAX_TRANSCRIPT_SEARCH_QUERY_LENGTH = 4_096;
/** Maximum UTF-8 bytes accepted in a literal transcript search query. */
export const MAX_TRANSCRIPT_SEARCH_QUERY_BYTES = 16 * 1024;
/** Maximum matches retained by one search result. */
export const MAX_TRANSCRIPT_SEARCH_MATCHES = 4_096;
/** Maximum transcript content bytes scanned by one search result. */
export const MAX_TRANSCRIPT_SEARCH_SCAN_BYTES = 8 * 1024 * 1024;
/** Maximum rows projected into a history window. */
export const MAX_TRANSCRIPT_SEARCH_WINDOW = 1_024;

export type TranscriptSearchLimitReason = "matches" | "scan-bytes" | "matches-and-scan-bytes";

/** A literal match whose entry identity remains stable across row updates. */
export interface TranscriptSearchMatch {
  readonly entryId: TranscriptKey;
  /** Type-prefixed identity, matching TranscriptController's key semantics. */
  readonly entryKey: string;
  readonly entryIndex: number;
  readonly start: number;
  readonly end: number;
}

interface TranscriptSearchResultBase {
  readonly query: string;
  readonly matches: readonly TranscriptSearchMatch[];
  readonly scannedEntries: number;
  readonly scannedBytes: number;
}

export type TranscriptSearchResult =
  | (TranscriptSearchResultBase & {
      readonly kind: "empty";
      readonly query: "";
      readonly truncated: false;
    })
  | (TranscriptSearchResultBase & {
      readonly kind: "not-found";
      readonly truncated: false;
    })
  | (TranscriptSearchResultBase & {
      readonly kind: "matches";
      readonly truncated: false;
    })
  | (TranscriptSearchResultBase & {
      readonly kind: "limit";
      readonly reason: TranscriptSearchLimitReason;
      readonly truncated: true;
    });

export interface TranscriptSearchOptions {
  readonly query?: string;
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly maxMatches?: number;
  readonly maxScanBytes?: number;
}

/** Search transcript entries without constructing a controller or copying rows. */
export function findTranscriptMatches(
  entries: readonly TranscriptEntry[],
  options: TranscriptSearchOptions = {},
): TranscriptSearchResult {
  const query = normalizeQuery(options.query ?? "", "transcript.search.query");
  const caseSensitive = normalizeBoolean(options.caseSensitive ?? true, "caseSensitive");
  const wholeWord = normalizeBoolean(options.wholeWord ?? false, "wholeWord");
  const maxMatches = boundedMaximum(
    options.maxMatches ?? MAX_TRANSCRIPT_SEARCH_MATCHES,
    MAX_TRANSCRIPT_SEARCH_MATCHES,
    "maxMatches",
  );
  const maxScanBytes = boundedMaximum(
    options.maxScanBytes ?? MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
    MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
    "maxScanBytes",
  );
  if (query.length === 0) {
    return Object.freeze({
      kind: "empty" as const,
      query: "" as const,
      matches: Object.freeze([]),
      scannedEntries: 0,
      scannedBytes: 0,
      truncated: false as const,
    });
  }
  const matches: TranscriptSearchMatch[] = [];
  let scannedBytes = 0;
  let scannedEntries = 0;
  let scanLimited = false;
  let matchLimited = false;
  const expression = new RegExp(escapeRegExp(query), caseSensitive ? "gu" : "giu");
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const entryBytes = utf8ByteLength(entry.content);
    if (scannedBytes + entryBytes > maxScanBytes) {
      scanLimited = true;
      break;
    }
    scannedEntries += 1;
    scannedBytes += entryBytes;
    expression.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = expression.exec(entry.content)) !== null) {
      const start = found.index;
      const end = start + found[0].length;
      if (wholeWord && !isWholeWord(entry.content, start, end)) continue;
      if (matches.length >= maxMatches) {
        matchLimited = true;
        break;
      }
      matches.push(
        Object.freeze({
          entryId: entry.id,
          entryKey: entryKey(entry.id),
          entryIndex: index,
          start,
          end,
        }),
      );
      if (found[0].length === 0) expression.lastIndex += 1;
    }
    if (matchLimited) break;
  }
  const frozenMatches = Object.freeze(matches);
  if (scanLimited || matchLimited) {
    const reason: TranscriptSearchLimitReason =
      scanLimited && matchLimited
        ? "matches-and-scan-bytes"
        : matchLimited
          ? "matches"
          : "scan-bytes";
    return Object.freeze({
      kind: "limit" as const,
      query,
      matches: frozenMatches,
      scannedEntries,
      scannedBytes,
      reason,
      truncated: true as const,
    });
  }
  return Object.freeze({
    kind: frozenMatches.length === 0 ? ("not-found" as const) : ("matches" as const),
    query,
    matches: frozenMatches,
    scannedEntries,
    scannedBytes,
    truncated: false as const,
  });
}

export function normalizeQuery(value: string, operation: string): string {
  if (typeof value !== "string")
    throw new ControllerInputError(`${operation} query must be a string`);
  if (value.length > MAX_TRANSCRIPT_SEARCH_QUERY_LENGTH) {
    throw new ControllerInputError(
      `${operation} query exceeds ${String(MAX_TRANSCRIPT_SEARCH_QUERY_LENGTH)} UTF-16 units`,
    );
  }
  if (utf8ByteLength(value) > MAX_TRANSCRIPT_SEARCH_QUERY_BYTES) {
    throw new ControllerInputError(
      `${operation} query exceeds ${String(MAX_TRANSCRIPT_SEARCH_QUERY_BYTES)} UTF-8 bytes`,
    );
  }
  return value;
}

export function normalizeQueryResult(value: string, operation: string): ControllerResult<string> {
  try {
    return success(normalizeQuery(value, operation));
  } catch (cause: unknown) {
    return failure(invalidInput(operation, describeValue(cause), "a bounded UTF-8 search query"));
  }
}

export function normalizeBoolean(value: boolean, operation: string): boolean {
  if (typeof value !== "boolean") throw new ControllerInputError(`${operation} must be a boolean`);
  return value;
}

export function boundedMaximum(value: number, maximum: number, name: string): number {
  if (!isFiniteInteger(value) || value < 1 || value > maximum) {
    throw new ControllerInputError(`${name} must be between 1 and ${String(maximum)}`);
  }
  return value;
}

function entryKey(value: TranscriptKey): string {
  return `${typeof value}:${String(value)}`;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isWholeWord(text: string, start: number, end: number): boolean {
  return (
    !isWordCharacter(previousCodePoint(text, start)) && !isWordCharacter(nextCodePoint(text, end))
  );
}

function previousCodePoint(text: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const previous = text.charCodeAt(index - 1);
  if (previous >= 0xdc00 && previous <= 0xdfff && index >= 2) {
    const leading = text.charCodeAt(index - 2);
    if (leading >= 0xd800 && leading <= 0xdbff) return text.slice(index - 2, index);
  }
  return text.slice(index - 1, index);
}

function nextCodePoint(text: string, index: number): string | undefined {
  const codePoint = text.codePointAt(index);
  return codePoint === undefined ? undefined : String.fromCodePoint(codePoint);
}

const WORD_CHARACTER = /^[\p{Letter}\p{Number}_]$/u;

function isWordCharacter(value: string | undefined): boolean {
  return value !== undefined && WORD_CHARACTER.test(value);
}

function describeValue(value: unknown): string {
  if (value instanceof Error) return `${value.name}:${value.message.length}`;
  return typeof value;
}
