import type { VirtualCell } from "./testing-virtual-screen.ts";
import { graphemeMetrics } from "./controllers/text-input-graphemes.ts";
import { at } from "./runtime/indexed.ts";

type CellStyle = Omit<VirtualCell, "text">;

const DEFAULT_STYLE: CellStyle = Object.freeze({
  inverse: false,
  foreground: null,
  background: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
});

/** The SGR parameters that only switch attributes on or off. */
const ATTRIBUTES: Readonly<Record<number, Partial<CellStyle>>> = {
  1: { bold: true },
  2: { dim: true },
  3: { italic: true },
  4: { underline: true },
  7: { inverse: true },
  22: { bold: false, dim: false },
  23: { italic: false },
  24: { underline: false },
  27: { inverse: false },
  39: { foreground: null },
  49: { background: null },
};

/** The first of the eight palette colours each parameter range sets. */
const PALETTE: readonly (readonly [
  first: number,
  layer: "foreground" | "background",
  color: number,
])[] = [
  [30, "foreground", 0],
  [40, "background", 0],
  [90, "foreground", 8],
  [100, "background", 8],
];

function styled(style: CellStyle, parameters: readonly number[]): CellStyle {
  let next = style;
  for (let index = 0; index < parameters.length; index += 1) {
    const parameter = at(parameters, index);
    const palette = PALETTE.find(([first]) => parameter >= first && parameter <= first + 7);
    if (parameter === 0) next = DEFAULT_STYLE;
    else if (palette !== undefined) {
      const [first, layer, color] = palette;
      next = { ...next, [layer]: parameter - first + color };
    } else if (parameter === 38 || parameter === 48) {
      const mode = parameters[index + 1];
      const count = mode === 5 ? 1 : mode === 2 ? 3 : 0;
      const values = parameters.slice(index + 2, index + 2 + count);
      if (count > 0 && values.length === count) {
        const color = mode === 5 ? values[0] : `rgb(${values.join(",")})`;
        next = { ...next, [parameter === 38 ? "foreground" : "background"]: color };
        index += count + 1;
      }
    } else next = { ...next, ...ATTRIBUTES[parameter] };
  }
  return next;
}

interface Region {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** The cells, cursor and pen of a terminal screen. */
export class VirtualGrid {
  readonly cells: VirtualCell[][];
  column = 0;
  row = 0;
  visible = true;
  readonly #columns: number;
  readonly #rows: number;
  #style = DEFAULT_STYLE;
  /** What a scroll moves: the rows and, with side margins, the columns; each end is exclusive. */
  #scrolled: Region;
  #sideMargins = false;

  constructor(columns: number, rows: number) {
    this.#columns = columns;
    this.#rows = rows;
    this.#scrolled = { top: 0, bottom: rows, left: 0, right: columns };
    this.cells = Array.from({ length: rows }, () =>
      Array.from({ length: columns }, () => this.#blank()),
    );
  }

  newline(): void {
    this.column = 0;
    this.row = Math.min(this.#rows - 1, this.row + 1);
  }

  /** Places each grapheme in its cells; the second cell of a wide one holds no text. */
  print(run: string): void {
    const { boundaries, widths } = graphemeMetrics(run);
    widths.forEach((width, index) => {
      const text = run.slice(boundaries[index], boundaries[index + 1]);
      for (let cell = 0; cell < width; cell += 1) {
        if (this.column < this.#columns)
          at(this.cells, this.row)[this.column] = { text: cell === 0 ? text : "", ...this.#style };
        this.column = Math.min(this.#columns, this.column + 1);
      }
    });
  }

  /** Runs one control sequence: its parameter bytes and its final byte. */
  control(payload: string, final: string): void {
    const privateMode = payload.startsWith("?");
    const parameters = parseParameters(privateMode ? payload.slice(1) : payload);
    if (final === "J") this.#eraseDisplay(parameters[0] ?? 0, privateMode);
    else if (final === "K") this.#eraseLine(parameters[0] ?? 0);
    else if (final === "H" || final === "f") {
      this.row = clamp((parameters[0] ?? 1) - 1, 0, this.#rows - 1);
      this.column = clamp((parameters[1] ?? 1) - 1, 0, this.#columns - 1);
    } else if (privateMode) {
      if (final === "h" || final === "l") this.#switch(parameters[0], final === "h");
    } else if (final === "r" || (final === "s" && this.#sideMargins)) {
      this.#setMargins(final === "r", parameters);
    } else if (final === "m") {
      this.#style = styled(this.#style, parameters.length === 0 ? [0] : parameters);
    } else if (!this.#edit(final, parameters[0] || 1)) this.#move(final, parameters[0] || 1);
  }

  #switch(mode: number | undefined, on: boolean): void {
    if (mode === 25) this.visible = on;
    else if (mode === 69) {
      this.#sideMargins = on;
      this.#scrolled = { ...this.#scrolled, left: 0, right: this.#columns };
    }
  }

  #setMargins(vertical: boolean, parameters: readonly number[]): void {
    const size = vertical ? this.#rows : this.#columns;
    const first = (parameters[0] || 1) - 1;
    const end = Math.min(parameters[1] || size, size);
    if (end - first < 2) return;
    this.#scrolled = {
      ...this.#scrolled,
      ...(vertical ? { top: first, bottom: end } : { left: first, right: end }),
    };
    this.row = 0;
    this.column = 0;
  }

  /** Inserts, deletes, erases or scrolls `count` cells or rows; false for another final byte. */
  #edit(final: string, count: number): boolean {
    const { top, bottom, left, right } = this.#scrolled;
    const within =
      this.column >= left && this.column < right && this.row >= top && this.row < bottom;
    if (final === "S") this.#scroll(top, count);
    else if (final === "T") this.#scroll(top, -count);
    else if (final === "M" || final === "L") {
      if (!within) return true;
      this.#scroll(this.row, final === "M" ? count : -count);
      this.column = left;
    } else if (final === "X") {
      at(this.cells, this.row).fill(this.#blank(), this.column, this.column + count);
    } else if (final === "P" || final === "@") {
      if (!within) return true;
      const line = at(this.cells, this.row);
      const blanks = this.#blanks(Math.min(count, right - this.column));
      const kept = line.slice(this.column, right);
      const moved =
        final === "P"
          ? [...kept.slice(blanks.length), ...blanks]
          : [...blanks, ...kept.slice(0, kept.length - blanks.length)];
      line.splice(this.column, moved.length, ...moved);
    } else return false;
    return true;
  }

  /** Moves the rows from `top` to the lower margin up by `count`, down when it is negative. */
  #scroll(top: number, count: number): void {
    const { bottom, left, right } = this.#scrolled;
    const before = this.cells.slice(top, bottom).map((line) => line.slice(left, right));
    for (let row = top; row < bottom; row += 1) {
      const moved = before[row - top + count] ?? this.#blanks(right - left);
      at(this.cells, row).splice(left, right - left, ...moved);
    }
  }

  #blanks(count: number): VirtualCell[] {
    return Array.from({ length: count }, () => this.#blank());
  }

  #blank(): VirtualCell {
    return { text: " ", ...this.#style };
  }

  #eraseDisplay(mode: number, privateMode: boolean): void {
    if (mode === 2) {
      for (const row of this.cells) row.fill(this.#blank());
    } else if (mode === 0 && !privateMode) {
      at(this.cells, this.row).fill(this.#blank(), this.column);
      for (const row of this.cells.slice(this.row + 1)) row.fill(this.#blank());
    }
  }

  #eraseLine(mode: number): void {
    const line = at(this.cells, this.row);
    if (mode === 0) line.fill(this.#blank(), this.column);
    else if (mode === 1) line.fill(this.#blank(), 0, this.column + 1);
    else if (mode === 2) line.fill(this.#blank());
  }

  /** Cursor movement by `count`; another final byte is ignored. */
  #move(final: string, count: number): void {
    const across = (column: number): void => {
      this.column = clamp(column, 0, this.#columns - 1);
    };
    const down = (row: number): void => {
      this.row = clamp(row, 0, this.#rows - 1);
      across(this.column);
    };
    if (final === "A") down(this.row - count);
    else if (final === "B") down(this.row + count);
    else if (final === "d") down(count - 1);
    else if (final === "C") across(this.column + count);
    else if (final === "D") across(this.column - count);
    else if (final === "G") across(count - 1);
  }
}

function parseParameters(value: string): readonly number[] {
  if (value.length === 0) return [];
  return value.split(";").map((part) => {
    const parsed = Number.parseInt(part, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  });
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
