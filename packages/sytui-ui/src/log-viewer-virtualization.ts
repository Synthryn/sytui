import { VirtualList, type VirtualListDataSource } from "@sytui/core";
import type { PhysicalLogLine } from "./log-viewer-filtering.ts";

function materialize(
  lines: readonly PhysicalLogLine[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly PhysicalLogLine[] {
  const start = followTail
    ? Math.max(0, lines.length - limit)
    : Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, lines.length - limit));
  return lines.slice(start, start + limit);
}

export function materializeWithVirtualList(
  lines: readonly PhysicalLogLine[],
  limit: number,
  offset: number,
  followTail: boolean,
  anchorId?: string,
): readonly PhysicalLogLine[] {
  if (limit < 1 || lines.length === 0) return [];
  const source: VirtualListDataSource<PhysicalLogLine> = {
    count: lines.length,
    getKey: (index) => {
      const line = lines[index];
      return line === undefined ? `log-missing-${String(index)}` : String(line.id);
    },
    getItem: (index) => {
      const line = lines[index];
      if (line === undefined) throw new Error("log line is missing from its bounded source");
      return line;
    },
    findIndex: (key) => lines.findIndex((line) => String(line.id) === key),
  };
  const virtual = new VirtualList({
    source,
    viewport: { columns: 1, rows: Math.max(1, limit) },
    overscan: 0,
  });
  const anchored =
    anchorId === undefined ? -1 : lines.findIndex((line) => String(line.recordId) === anchorId);
  const start = followTail
    ? Math.max(0, lines.length - limit)
    : anchored >= 0
      ? Math.min(anchored, Math.max(0, lines.length - limit))
      : Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, lines.length - limit));
  const window = virtual.scrollTo(start);
  return window.ok
    ? window.value.rows.map((row) => row.item)
    : materialize(lines, limit, offset, followTail);
}
