import type { DiffCounts, DiffProps, DiffWidthMode, NormalizedDiffLine } from "./diff-model.ts";
import type { UIKey } from "@sytui/jsx";
import { boundedOffset } from "./diff-validation.ts";

export function materializeRows(
  rows: readonly NormalizedDiffLine[],
  limit: number,
  offset: number,
): readonly NormalizedDiffLine[] {
  const start = boundedOffset(offset);
  if (rows.length <= limit && start === 0) return rows;
  const visibleStart = Math.min(start, Math.max(0, rows.length - 1));
  if (limit === 1) return Object.freeze([rows[visibleStart] ?? truncationRow("empty")]);
  let prefix = visibleStart > 0 ? 1 : 0;
  let suffix = visibleStart + 1 < rows.length ? 1 : 0;
  if (prefix + suffix >= limit) suffix = 0;
  if (prefix + suffix >= limit) prefix = 0;
  const contentLimit = Math.max(1, limit - prefix - suffix);
  const visible = rows.slice(visibleStart, visibleStart + contentLimit);
  return Object.freeze([
    ...(prefix === 0 ? [] : [truncationRow(syntheticRowId("before", visibleStart), visibleStart)]),
    ...visible,
    ...(suffix === 0
      ? []
      : [
          truncationRow(
            syntheticRowId("after", visibleStart + visible.length),
            rows.length - visibleStart - visible.length,
          ),
        ]),
  ]);
}

export function widthMode(columns: number): DiffWidthMode {
  return columns < 32 ? "minimal" : columns < 64 ? "compact" : columns < 96 ? "standard" : "wide";
}

export function resolveDisplayMode(
  view: DiffProps["view"],
  mode: DiffProps["mode"],
  sideBySide: boolean | undefined,
): "unified" | "side-by-side" {
  return sideBySide === true || view === "split" || mode === "split"
    ? "side-by-side"
    : view === "side-by-side" || mode === "side-by-side"
      ? "side-by-side"
      : "unified";
}

export function countRows(rows: readonly NormalizedDiffLine[]): DiffCounts {
  let added = 0;
  let removed = 0;
  let context = 0;
  for (const row of rows) {
    if (row.oldContent !== undefined || row.newContent !== undefined) {
      if (row.oldContent !== undefined) removed += 1;
      if (row.newContent !== undefined) added += 1;
    } else if (row.kind === "added") added += 1;
    else if (row.kind === "removed") removed += 1;
    else if (row.kind === "context") context += 1;
  }
  return { added, removed, context };
}

export function diffSummary(counts: DiffCounts, total: number): string {
  return `${String(counts.added)} additions, ${String(counts.removed)} deletions, ${String(total)} lines`;
}

export function truncationRow(id: UIKey, remaining = 0): NormalizedDiffLine {
  const suffix = remaining > 0 ? ` (${String(remaining)} more)` : "";
  return { id, kind: "meta", content: `... diff truncated${suffix}` };
}

function syntheticRowId(kind: "before" | "after", offset: number): string {
  return `__sytui_diff_truncation__:${kind}:${String(offset)}`;
}
