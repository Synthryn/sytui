import type { Report } from "./report.ts";

interface Cells {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

/** The rectangle that `found` tells by its numbers. */
function cellsOf(found: RegExpExecArray | null): Cells | null {
  if (found === null) return null;
  const [column = 0, row = 0, width = 0, height = 0] = found.slice(1).map(Number);
  return { column, row, width, height };
}

/** Where an element shows by its report; nothing where its text runs out of it. */
function shownOf(told: string): Cells | null {
  const rect = cellsOf(/^rect (-?\d+),(-?\d+) (\d+)x(\d+)/u.exec(told));
  const extent = /"extent":\{"width":(\d+),"height":(\d+)\}/u.exec(told)?.slice(1).map(Number);
  const [width = 0, height = 0] = extent ?? [];
  if (rect === null || width > rect.width || height > rect.height) return null;
  return cellsOf(/shown (-?\d+),(-?\d+) (\d+)x(\d+)/u.exec(told));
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
 * engine, and where an element shows is told by the host.
 */
export function hitsBeside({ hits, elements }: Report): readonly string[] {
  return hits.flatMap((runs, row) =>
    namesIn(runs).flatMap((name, column) => {
      const shown = shownOf(elements[name] ?? "");
      const isRight = shown === null || holds(shown, column, row);
      return isRight ? [] : [`${name} is hit at ${String(column)},${String(row)}`];
    }),
  );
}
