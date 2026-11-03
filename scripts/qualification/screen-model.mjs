// Minimal cell screen for cell-route goldens: absolute cursor addressing,
// printable text, erase-display, and the 24-bit background of each cell. Other
// colors, modes, OSC and APC are parsed and discarded. Enough for hosts that
// address every cell with CUP.
const ESC = 0x1b;

/**
 * @param {Uint8Array | string} bytes
 * @param {{ columns: number, rows: number }} size
 * @returns {string[]} one string per row, right-trimmed
 */
export function renderCells(bytes, size) {
  return renderStyledCells(bytes, size).rows;
}

/** The background a run of SGR parameters leaves: `#rrggbb`, `null` for the default. */
function nextBackground(current, params) {
  const values = params === "" ? [0] : params.split(";").map(Number);
  let background = current;
  for (let at = 0; at < values.length; at += 1) {
    const value = values[at];
    if (value === 0 || value === 49) {
      background = null;
    } else if (value === 48 && values[at + 1] === 2) {
      const [red, green, blue] = values.slice(at + 2, at + 5);
      background = `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
      at += 4;
    } else if ((value === 48 || value === 38) && values[at + 1] === 5) {
      background = value === 48 ? `indexed:${String(values[at + 2])}` : background;
      at += 2;
    } else if (value === 38 && values[at + 1] === 2) {
      at += 4;
    }
  }
  return background;
}

/**
 * @param {Uint8Array | string} bytes
 * @param {{ columns: number, rows: number }} size
 * @returns {{ rows: string[], backgrounds: (string | null)[][] }} the right-trimmed
 *   rows and the background of every cell
 */
export function renderStyledCells(bytes, size) {
  const text = typeof bytes === "string" ? bytes : new TextDecoder("utf-8").decode(bytes);
  const grid = Array.from({ length: size.rows }, () =>
    Array.from({ length: size.columns }, () => " "),
  );
  const backgrounds = Array.from({ length: size.rows }, () =>
    Array.from({ length: size.columns }, () => null),
  );
  let background = null;
  let row = 0;
  let col = 0;
  const chars = Array.from(text);
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (char.codePointAt(0) !== ESC) {
      if (char === "\r") {
        col = 0;
      } else if (char === "\n") {
        row = Math.min(size.rows - 1, row + 1);
      } else if (char >= " " && row < size.rows && col < size.columns) {
        grid[row][col] = char;
        backgrounds[row][col] = background;
        col += 1;
      }
      continue;
    }
    const kind = chars[index + 1];
    if (kind === "[") {
      let end = index + 2;
      while (end < chars.length && !/[@-~]/u.test(chars[end])) {
        end += 1;
      }
      const params = chars.slice(index + 2, end).join("");
      const final = chars[end];
      if (final === "H" && /^[\d;]*$/u.test(params)) {
        const [r = "1", c = "1"] = params.split(";");
        row = Math.max(0, Number(r || 1) - 1);
        col = Math.max(0, Number(c || 1) - 1);
      } else if (final === "J" && params === "2") {
        for (const cells of grid) {
          cells.fill(" ");
        }
        for (const cells of backgrounds) {
          cells.fill(null);
        }
      } else if (final === "m" && /^[\d;]*$/u.test(params)) {
        background = nextBackground(background, params);
      }
      index = end;
    } else if (kind === "]" || kind === "_" || kind === "P") {
      let end = index + 2;
      while (
        end < chars.length &&
        chars[end] !== "\u0007" &&
        !(chars[end] === "\\" && chars[end - 1].codePointAt(0) === ESC)
      ) {
        end += 1;
      }
      index = end;
    } else {
      index += 1;
    }
  }
  return { rows: grid.map((cells) => cells.join("").trimEnd()), backgrounds };
}
