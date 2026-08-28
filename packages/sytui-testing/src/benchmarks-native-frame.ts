import type { NativeFrameSnapshot } from "@sytui/host-node";
import type { JsonValue } from "@sytui/spec";

export function nativeFrameProof(frame: NativeFrameSnapshot, texts: readonly string[]): JsonValue {
  const spans = frame.spans
    .filter((span) => texts.length === 0 || texts.includes(span.text))
    .map((span) => ({
      column: span.column,
      id: span.id,
      row: span.row,
      text: span.text,
      width: span.width,
    }));
  const cells = frame.cells.map((cell) => nativeFrameCellProof(cell));
  return {
    cells,
    cellCount: frame.cells.length,
    columns: frame.columns,
    cursor:
      frame.cursor === null
        ? null
        : {
            column: frame.cursor.column,
            row: frame.cursor.row,
            shape: frame.cursor.shape,
            visible: frame.cursor.visible,
          },
    frameHash: frame.frameHash,
    rows: frame.rows,
    spanCount: frame.spans.length,
    spans,
  };
}

export function nativeFrameCellProof(cell: NativeFrameSnapshot["cells"][number]): JsonValue {
  return { headOffset: cell.headOffset, kind: cell.kind, spanId: cell.spanId };
}

export function nativeFrameSpanProof(span: NativeFrameSnapshot["spans"][number]): JsonValue {
  return {
    column: span.column,
    id: span.id,
    row: span.row,
    styleId: span.styleId,
    text: span.text,
    width: span.width,
  };
}
