import type { UIKey } from "@sytui/jsx";
import type { LogViewerController, LogViewerFilter } from "./log-viewer-model.ts";
import type { LogViewerEntry, LogViewerLevel, LogViewerStream } from "./log-viewer.ts";
import { boundedComponentId } from "./component-utils.ts";
import { materializeWithVirtualList } from "./log-viewer-virtualization.ts";
import {
  LOG_VIEWER_CONTENT_TRUNCATION_MARKER,
  MAX_LOG_VIEWER_ENTRIES,
  MAX_LOG_VIEWER_LINE_LENGTH,
  MAX_LOG_VIEWER_SEARCH_LENGTH,
  boundedText,
} from "./log-viewer-validation.ts";

export interface PhysicalLogLine {
  readonly id: UIKey;
  readonly recordId: UIKey;
  readonly text: string;
  readonly timestamp?: string;
  readonly level?: LogViewerLevel;
  readonly stream?: LogViewerStream;
}

interface BoundedRecords {
  readonly logicalCount: number;
  readonly omitted: number;
  readonly start: number;
  readonly records: readonly LogViewerEntry[];
}

interface FlattenedRecords {
  readonly lines: readonly PhysicalLogLine[];
  readonly omitted: boolean;
  readonly matchedCount: number;
}

export interface LogSearchSpec {
  readonly value: string;
  readonly folded: string;
  readonly caseSensitive: boolean;
  readonly truncated: boolean;
}

interface PreparedLogWindow {
  readonly bounded: BoundedRecords;
  readonly flattened: FlattenedRecords;
  readonly physicalLines: readonly PhysicalLogLine[];
  readonly overflowed: boolean;
  readonly paused: boolean;
  readonly followTail: boolean;
  readonly search: LogSearchSpec;
  readonly window: readonly PhysicalLogLine[];
}

export function prepareLogWindow(options: {
  readonly controller: LogViewerController | undefined;
  readonly entries: readonly LogViewerEntry[] | undefined;
  readonly lines: readonly string[] | undefined;
  readonly filter: LogViewerFilter | undefined;
  readonly search: string | undefined;
  readonly query: string | undefined;
  readonly caseSensitive: boolean;
  readonly offset: number;
  readonly requestedFollowTail: boolean | undefined;
  readonly requestedPaused: boolean | undefined;
  readonly limit: number;
}): PreparedLogWindow {
  const sourceEntries = options.controller?.snapshot.entries ?? options.entries;
  const bounded = boundedRecords(sourceEntries, options.lines);
  const search = normalizeSearch(options.search ?? options.query, options.caseSensitive);
  const flattened = flattenRecords(bounded.records, search, bounded.start, options.filter);
  const physicalLines = flattened.lines;
  const overflowed = bounded.omitted > 0 || flattened.omitted;
  const paused = options.requestedPaused ?? options.controller?.snapshot.paused ?? false;
  const followTail = options.requestedFollowTail ?? options.controller?.snapshot.followTail ?? true;
  const anchorId =
    options.controller === undefined
      ? undefined
      : paused || !followTail
        ? options.controller.anchorAt(options.limit, options.offset)
        : options.controller.anchorId;
  const window = materializeWithVirtualList(
    physicalLines,
    overflowed ? Math.max(0, options.limit - 1) : options.limit,
    options.offset,
    followTail && !paused,
    anchorId,
  );
  return { bounded, flattened, physicalLines, overflowed, paused, followTail, search, window };
}

function boundedRecords(
  entries: readonly LogViewerEntry[] | undefined,
  lines: readonly string[] | undefined,
): BoundedRecords {
  if (entries !== undefined) {
    const start = Math.max(0, entries.length - MAX_LOG_VIEWER_ENTRIES);
    return {
      logicalCount: entries.length,
      omitted: entries.length - (entries.length - start),
      start,
      records: entries.slice(start),
    };
  }
  const source = lines ?? [];
  const start = Math.max(0, source.length - MAX_LOG_VIEWER_ENTRIES);
  return {
    logicalCount: source.length,
    omitted: source.length - (source.length - start),
    start,
    records: source.slice(start).map((line, index) => ({ id: start + index, text: line })),
  };
}

function flattenRecords(
  records: readonly LogViewerEntry[],
  search: LogSearchSpec,
  sourceOffset = 0,
  filter: LogViewerFilter | undefined,
): FlattenedRecords {
  const flattened: PhysicalLogLine[] = [];
  let omitted = false;
  let matchedCount = 0;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) continue;
    if (filter !== undefined && !filter(record)) continue;
    const text = recordText(record);
    const lineWindow = splitLines(text);
    const lines = lineWindow.lines;
    omitted ||= lineWindow.truncated;
    const recordId = boundedComponentId(String(record.id ?? sourceOffset + index));
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      if (line === undefined) continue;
      if (!matchesSearch(line, search, record)) continue;
      matchedCount += 1;
      flattened.push({
        id: boundedComponentId(`${recordId}:${String(lineIndex)}`),
        recordId: record.id ?? sourceOffset + index,
        text: line,
        ...(record.timestamp === undefined
          ? {}
          : { timestamp: boundedText(record.timestamp, 128, "") }),
        ...(record.level === undefined ? {} : { level: record.level }),
        ...(record.stream === undefined ? {} : { stream: record.stream }),
      });
      if (flattened.length >= MAX_LOG_VIEWER_ENTRIES) {
        omitted ||= index < records.length - 1 || lineIndex < lines.length - 1;
        return { lines: flattened, omitted, matchedCount };
      }
    }
  }
  return { lines: flattened, omitted, matchedCount };
}

function normalizeSearch(value: string | undefined, caseSensitive: boolean): LogSearchSpec {
  const bounded = boundedText(value, MAX_LOG_VIEWER_SEARCH_LENGTH, "");
  return {
    value: bounded,
    folded: caseSensitive ? bounded : bounded.toLowerCase(),
    caseSensitive,
    truncated: value !== undefined && bounded.length < value.length,
  };
}

function matchesSearch(value: string, search: LogSearchSpec, record?: LogViewerEntry): boolean {
  if (search.value.length === 0) return true;
  const metadata =
    record === undefined
      ? value
      : `${value} ${record.timestamp ?? ""} ${record.level ?? ""} ${record.stream ?? ""}`;
  return (search.caseSensitive ? metadata : metadata.toLowerCase()).includes(search.folded);
}

function recordText(record: LogViewerEntry): string {
  const source = record.message ?? record.text ?? record.content ?? "";
  const value = boundedText(source, MAX_LOG_VIEWER_LINE_LENGTH, "");
  return value.length === source.length
    ? value
    : `${value}\n${LOG_VIEWER_CONTENT_TRUNCATION_MARKER}`;
}

interface LogLineWindow {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

function splitLines(value: string): LogLineWindow {
  const lines: string[] = [];
  let start = 0;
  while (lines.length < MAX_LOG_VIEWER_ENTRIES) {
    const newline = value.indexOf("\n", start);
    if (newline < 0) {
      lines.push(value.slice(start));
      return {
        lines: Object.freeze(
          lines.map((line) =>
            boundedText(line.replace(/\r$/u, ""), MAX_LOG_VIEWER_LINE_LENGTH, ""),
          ),
        ),
        truncated: false,
      };
    }
    lines.push(value.slice(start, newline));
    start = newline + 1;
  }
  return {
    lines: Object.freeze(
      lines.map((line) => boundedText(line.replace(/\r$/u, ""), MAX_LOG_VIEWER_LINE_LENGTH, "")),
    ),
    truncated: true,
  };
}
