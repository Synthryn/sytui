import type { UnicodeProfileId } from "../core/unicode-profile.ts";

interface SelectionPaintMetadata {
  readonly styleId: string;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly rendererSelected?: boolean;
}

export interface SelectionPresentationFrame {
  readonly unicodeProfile: UnicodeProfileId;
  readonly columns: number;
  readonly rows: number;
  readonly cursor: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
    readonly shape: string;
  }> | null;
  readonly spans: readonly (SelectionPaintMetadata &
    Readonly<{
      readonly id: string;
      readonly row: number;
      readonly column: number;
      readonly width: number;
      readonly text: string;
      readonly sourceNode: string | null;
      readonly sourceStart: number | null;
      readonly sourceEnd: number | null;
    }>)[];
  readonly cells: readonly (SelectionPaintMetadata &
    Readonly<{
      readonly kind: string;
      readonly spanId: string | null;
      readonly headOffset: number | null;
    }>)[];
}

function samePaintMetadata(left: SelectionPaintMetadata, right: SelectionPaintMetadata): boolean {
  if ((left.selectable !== false) !== (right.selectable !== false)) return false;
  if ((left.rendererSelected === true) !== (right.rendererSelected === true)) return true;
  return left.styleId === right.styleId && (left.selected === true) === (right.selected === true);
}

/** Content equivalence is not permission to preserve a gesture across owners. */
export function sameSelectionPresentationFrame(
  left: SelectionPresentationFrame,
  right: SelectionPresentationFrame,
): boolean {
  if (
    left.unicodeProfile !== right.unicodeProfile ||
    left.columns !== right.columns ||
    left.rows !== right.rows ||
    left.spans.length !== right.spans.length ||
    left.cells.length !== right.cells.length
  )
    return false;
  const a = left.cursor,
    b = right.cursor;
  if (
    a === null
      ? b !== null
      : b === null ||
        a.column !== b.column ||
        a.row !== b.row ||
        a.visible !== b.visible ||
        a.shape !== b.shape
  )
    return false;
  return (
    left.spans.every((span, index) => {
      const next = right.spans[index];
      return (
        next !== undefined &&
        span.id === next.id &&
        span.row === next.row &&
        span.column === next.column &&
        span.width === next.width &&
        span.text === next.text &&
        span.sourceNode === next.sourceNode &&
        span.sourceStart === next.sourceStart &&
        span.sourceEnd === next.sourceEnd &&
        samePaintMetadata(span, next)
      );
    }) &&
    left.cells.every((cell, index) => {
      const next = right.cells[index];
      return (
        next !== undefined &&
        cell.kind === next.kind &&
        cell.spanId === next.spanId &&
        cell.headOffset === next.headOffset &&
        samePaintMetadata(cell, next)
      );
    })
  );
}
