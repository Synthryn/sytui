import { type UIElement, View as NativeView } from "@sytui/jsx";
import { type VirtualListWindow } from "@sytui/core";
import { MAX_SCROLL_OFFSET } from "./scroll-area.ts";
import { cells, fraction } from "./component-helpers.ts";
import { MAX_RENDERED_ROWS } from "./virtualized-list-validation.ts";

/** Fixed style lengths stay within the shared style validator's cell bound. */
const MAX_SPACER_HEIGHT = 32_768;
const MAX_SPACER_CHUNKS = Math.ceil(MAX_SCROLL_OFFSET / MAX_SPACER_HEIGHT);
/** Native scroll offsets use the engine's single-dimension cell bound. */
const MAX_NATIVE_OFFSET = 32_768;

export interface VirtualWindowGeometry {
  readonly logicalOffsetRow: number;
  readonly sceneOffsetRow: number;
  readonly usesGlobalOrigin: boolean;
  readonly beforeHeight: number;
  readonly afterHeight: number;
  readonly renderStart: number;
  readonly renderEnd: number;
}

export function resolveWindowGeometry(
  window: VirtualListWindow<unknown>,
  rowHeight: number,
): VirtualWindowGeometry {
  const logicalOffsetRow = checkedCellExtent(window.offset, rowHeight, "virtualized list offset");
  const visibleRows = window.visibleEnd - window.visibleStart;
  if (visibleRows > MAX_RENDERED_ROWS) {
    throw new Error("virtualized viewport exceeds the bounded materialization limit");
  }

  const contextLimit = Math.max(0, MAX_RENDERED_ROWS - visibleRows);
  const maxSpacerRows = Math.floor(MAX_SCROLL_OFFSET / rowHeight);
  const beforeRows = Math.min(
    window.visibleStart - window.start,
    Math.floor(contextLimit / 2),
    maxSpacerRows,
  );
  const afterRows = Math.min(
    window.end - window.visibleEnd,
    contextLimit - beforeRows,
    maxSpacerRows,
  );
  const renderStart = window.visibleStart - beforeRows;
  const renderEnd = window.visibleEnd + afterRows;
  const beforeHeight = checkedCellExtent(renderStart, rowHeight, "virtualized list prefix");
  const afterHeight = checkedCellExtent(afterRows, rowHeight, "virtualized list suffix");
  const usesGlobalOrigin = logicalOffsetRow <= MAX_NATIVE_OFFSET;

  return {
    logicalOffsetRow,
    sceneOffsetRow: usesGlobalOrigin
      ? logicalOffsetRow
      : checkedCellExtent(beforeRows, rowHeight, "virtualized list virtual origin"),
    usesGlobalOrigin,
    beforeHeight,
    afterHeight,
    renderStart,
    renderEnd,
  };
}

export function checkedCellExtent(rowCount: number, rowHeight: number, label: string): number {
  const extent = rowCount * rowHeight;
  if (!Number.isSafeInteger(extent) || extent < 0) {
    throw new Error(`${label} exceeds the supported cell range`);
  }
  return extent;
}

export function spacerChunks(height: number): readonly UIElement[] {
  if (!Number.isSafeInteger(height) || height < 0 || height > MAX_SCROLL_OFFSET) {
    throw new Error("virtualized spacer exceeds the bounded scene scroll range");
  }
  const chunks: UIElement[] = [];
  let remaining = height;
  while (remaining > 0 && chunks.length < MAX_SPACER_CHUNKS) {
    const chunk = Math.min(MAX_SPACER_HEIGHT, remaining);
    chunks.push(
      NativeView({
        style: {
          layout: { width: fraction(1), height: cells(chunk), overflow: "clip" },
          interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        },
      }),
    );
    remaining -= chunk;
  }
  if (remaining > 0) throw new Error("virtualized spacer chunk count exceeded");
  return chunks;
}
