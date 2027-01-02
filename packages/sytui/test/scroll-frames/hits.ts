import type { Report } from "./report.ts";

interface Cells {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

/** Where the report of an element says that it shows. */
function told(elements: Report["elements"], name: string): Cells | null {
  const found = /shown (-?\d+),(-?\d+) (\d+)x(\d+)/u.exec(elements[name] ?? "");
  if (found === null) return null;
  const [column = 0, row = 0, width = 0, height = 0] = found.slice(1).map(Number);
  return { column, row, width, height };
}

const holds = (cells: Cells, column: number, row: number): boolean =>
  column >= cells.column &&
  column < cells.column + cells.width &&
  row >= cells.row &&
  row < cells.row + cells.height;

/** What a press hits at each cell of a row, from the runs in the report. */
const namesIn = (row: string): readonly string[] =>
  row.split(" ").flatMap((run) => {
    const [name = "", count = "0"] = run.split("*");
    return Array<string>(Number(count)).fill(name);
  });

/**
 * The cells where a press hits an element beside where it shows. What is pressed is found by the
 * engine, and where an element shows is told by the host. A box without a size can be hit on the
 * text that runs out of it.
 */
export function hitsBeside({ hits, elements }: Report): readonly string[] {
  return hits.flatMap((runs, row) =>
    namesIn(runs).flatMap((name, column) => {
      const shown = told(elements, name);
      const isRight = shown === null || holds(shown, column, row);
      return isRight ? [] : [`${name} is hit at ${String(column)},${String(row)}`];
    }),
  );
}
