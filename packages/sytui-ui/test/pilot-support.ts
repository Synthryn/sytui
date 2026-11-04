import type { CellFrame } from "@sytui/spec";

/** One resolved terminal cell: its glyph and the style the native frame painted it with. */
export interface PaintedCell {
  readonly text: string;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly string[];
}

/** Expand a cell frame into a row-major grid of resolved cell paint. */
export function paintedGrid(frame: CellFrame): readonly (readonly PaintedCell[])[] {
  const styles = new Map(frame.styles.map((style) => [style.id, style]));
  const spans = new Map(frame.spans.map((span) => [span.id, span]));
  const grid: PaintedCell[][] = [];
  for (let row = 0; row < frame.rows; row += 1) {
    const cells: PaintedCell[] = [];
    for (let column = 0; column < frame.columns; column += 1) {
      const cell = frame.cells[row * frame.columns + column];
      if (cell === undefined)
        throw new Error(`missing frame cell ${String(row)},${String(column)}`);
      if (cell.kind === "empty") {
        cells.push(paint(" ", styles.get(cell.styleId)));
      } else if (cell.kind === "head") {
        const span = spans.get(cell.spanId);
        cells.push(paint(span?.text ?? " ", styles.get(span?.styleId ?? "")));
      } else {
        const span = spans.get(cell.spanId);
        cells.push(paint("", styles.get(span?.styleId ?? "")));
      }
    }
    grid.push(cells);
  }
  return grid;
}

function paint(text: string, style: CellFrame["styles"][number] | undefined): PaintedCell {
  return {
    text,
    foreground: style?.foreground ?? "default",
    background: style?.background ?? "default",
    attributes: style?.attributes ?? [],
  };
}

/** The painted cells of the first row containing `text`, starting at the text itself. */
export function paintOfText(
  grid: readonly (readonly PaintedCell[])[],
  text: string,
): readonly PaintedCell[] {
  for (const row of grid) {
    const line = row.map((cell) => cell.text).join("");
    const column = line.indexOf(text);
    if (column >= 0) return row.slice(column, column + text.length);
  }
  throw new Error(`text ${JSON.stringify(text)} is not painted`);
}

/** Distinct backgrounds of a painted cell run, in first-seen order. */
export function backgroundsOf(cells: readonly PaintedCell[]): readonly string[] {
  return [...new Set(cells.map((cell) => cell.background))];
}

/** Distinct foregrounds of the non-blank cells of a run. */
export function foregroundsOf(cells: readonly PaintedCell[]): readonly string[] {
  return [
    ...new Set(cells.filter((cell) => cell.text.trim() !== "").map((cell) => cell.foreground)),
  ];
}

/** Every distinct background in the grid. */
export function gridBackgrounds(grid: readonly (readonly PaintedCell[])[]): readonly string[] {
  return [...new Set(grid.flatMap((row) => row.map((cell) => cell.background)))];
}

/** A compact text dump: glyph rows, then a background-initial row per grid row. */
export function describeGrid(grid: readonly (readonly PaintedCell[])[]): string {
  return grid
    .map(
      (row) =>
        `${row.map((cell) => (cell.text === "" ? "" : cell.text)).join("")}|${row.map((cell) => cell.background.slice(0, 1)).join("")}`,
    )
    .join("\n");
}
