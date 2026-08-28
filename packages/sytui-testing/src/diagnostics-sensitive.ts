import type { NativeAnsiSpan } from "@sytui/host-node";
import type { AccessibilityNode, CellFrame } from "@sytui/spec";

import type { ComponentTestOutput } from "./component-renderer-types.ts";
import type { DiagnosticNativeAnsiRange } from "./diagnostics-capture.ts";

const MAX_SENSITIVE_RANGES = 16_384;

interface SpanInterval {
  readonly end: number;
  readonly owner: string;
  readonly start: number;
}

interface RowIntervalIndex {
  readonly intervals: readonly SpanInterval[];
  readonly prefixEnds: readonly number[];
  readonly starts: readonly number[];
}

/** Resolve sensitive owners without repeatedly scanning the accessibility list. */
export function sensitiveNodeIds(output: ComponentTestOutput): ReadonlySet<string> {
  const ids = new Set<string>();
  const accessibilityBounds = new Map<string, AccessibilityNode["bounds"]>();
  const sensitiveNodes = output.scene.nodes.filter((node) => node.semantics?.sensitive === true);
  if (sensitiveNodes.length === 0) return ids;
  for (const node of output.accessibility.nodes) {
    if (!accessibilityBounds.has(node.id)) accessibilityBounds.set(node.id, node.bounds);
  }
  const allOwners = new Set<string>();
  const rows = new Map<number, SpanInterval[]>();
  for (const span of output.frame.spans) {
    allOwners.add(span.semanticOwner);
    const row = rows.get(span.row) ?? [];
    row.push({
      end: span.startColumn + span.width,
      owner: span.semanticOwner,
      start: span.startColumn,
    });
    rows.set(span.row, row);
  }
  const indexes = intervalIndexes(rows);
  for (const node of sensitiveNodes) {
    const bounds = accessibilityBounds.get(node.id);
    if (bounds === null || bounds === undefined) {
      for (const owner of allOwners) ids.add(owner);
      continue;
    }
    const before = ids.size;
    for (let row = bounds.row; row < bounds.row + bounds.height; row += 1) {
      const index = indexes.get(row);
      if (index === undefined) continue;
      for (const interval of overlappingIntervals(
        index,
        bounds.column,
        bounds.column + bounds.width,
      )) {
        ids.add(interval.owner);
      }
    }
    if (ids.size === before) ids.add(node.id);
  }
  return ids;
}

/** Map sensitive frame spans to native byte ranges in near-linear indexed scans. */
export function sensitiveCaptureRanges(
  frame: CellFrame,
  ansiSpans: readonly NativeAnsiSpan[] | undefined,
  redactedNodeIds: ReadonlySet<string>,
  outputLength: number,
): readonly DiagnosticNativeAnsiRange[] | undefined {
  if (redactedNodeIds.size === 0) return undefined;
  if (ansiSpans === undefined || ansiSpans.length === 0) return fullOutputRange(outputLength);
  if (ansiSpans.length > MAX_SENSITIVE_RANGES) return fullOutputRange(outputLength);

  const rows = new Map<number, SpanInterval[]>();
  for (const span of frame.spans) {
    if (!redactedNodeIds.has(span.semanticOwner)) continue;
    const row = rows.get(span.row) ?? [];
    row.push({
      end: span.startColumn + span.width,
      owner: span.semanticOwner,
      start: span.startColumn,
    });
    rows.set(span.row, row);
  }
  const indexes = intervalIndexes(rows);
  const ranges: DiagnosticNativeAnsiRange[] = [];
  for (const ansiSpan of ansiSpans) {
    const index = indexes.get(ansiSpan.row);
    if (
      index !== undefined &&
      hasOverlap(index, ansiSpan.column, ansiSpan.column + ansiSpan.width)
    ) {
      ranges.push({ start: ansiSpan.start, end: ansiSpan.end });
    }
  }
  return ranges.length === 0 ? fullOutputRange(outputLength) : Object.freeze(ranges);
}

function intervalIndexes(rows: Map<number, SpanInterval[]>): ReadonlyMap<number, RowIntervalIndex> {
  const indexes = new Map<number, RowIntervalIndex>();
  for (const [row, intervals] of rows) {
    intervals.sort((left, right) => left.start - right.start || left.end - right.end);
    const starts: number[] = [];
    const prefixEnds: number[] = [];
    let maximumEnd = Number.NEGATIVE_INFINITY;
    for (const interval of intervals) {
      starts.push(interval.start);
      maximumEnd = Math.max(maximumEnd, interval.end);
      prefixEnds.push(maximumEnd);
    }
    indexes.set(row, { intervals, prefixEnds, starts });
  }
  return indexes;
}

function overlappingIntervals(
  index: RowIntervalIndex,
  start: number,
  end: number,
): readonly SpanInterval[] {
  if (end <= start) return [];
  const limit = upperBound(index.starts, end);
  const matches: SpanInterval[] = [];
  for (let position = 0; position < limit; position += 1) {
    const interval = index.intervals[position];
    if (interval !== undefined && interval.end > start) matches.push(interval);
  }
  return matches;
}

function hasOverlap(index: RowIntervalIndex, start: number, end: number): boolean {
  if (end <= start) return false;
  const limit = upperBound(index.starts, end);
  return limit > 0 && (index.prefixEnds[limit - 1] ?? Number.NEGATIVE_INFINITY) > start;
}

function upperBound(values: readonly number[], target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const value = values[middle];
    if (value !== undefined && value < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function fullOutputRange(outputLength: number): readonly DiagnosticNativeAnsiRange[] {
  return outputLength === 0 ? Object.freeze([]) : Object.freeze([{ start: 0, end: outputLength }]);
}
