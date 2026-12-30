/**
 * The column that decides which element a pointer is over. Boxes stand where their text is in
 * reading order, so where the terminal shows right-to-left text turned, the letter under the
 * pointer belongs to the box at `textColumn`. Where the pointer itself is, as an event says it or
 * a drag measures it, stays `column`.
 */
export function overColumn(point: {
  readonly column: number;
  readonly textColumn?: number | undefined;
}): number {
  return point.textColumn ?? point.column;
}
