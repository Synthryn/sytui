// Minimal cell screen for cell-route goldens: absolute cursor addressing,
// printable text, erase-display, the 24-bit background of each cell, and the
// conceal attribute (SGR 8). Other colors, modes, OSC and APC are parsed and
// discarded. Enough for hosts that address every cell with CUP.
const ESC = 0x1b;

/**
 * @param {Uint8Array | string} bytes
 * @param {{ columns: number, rows: number }} size
 * @returns {string[]} one string per row, right-trimmed
 */
export function renderCells(bytes, size) {
  return renderStyledCells(bytes, size).rows;
}

/**
 * @param {Uint8Array | string} bytes
 * @param {{ columns: number, rows: number }} size
 * @returns {{ rows: string[], backgrounds: (string | null)[][] }} the right-trimmed
 *   rows and the background of every cell
 */
export function renderStyledCells(bytes, size) {
  const { grid, backgrounds } = paint(bytes, size);
  return { rows: grid.map((cells) => cells.join("").trimEnd()), backgrounds };
}

/**
 * The same screen with every glyph the terminal draws blanked: only cells
 * concealed by SGR 8 keep their text, because another layer draws them.
 * @param {Uint8Array | string} bytes
 * @param {{ columns: number, rows: number }} size
 * @returns {string[]} one string per row, right-trimmed
 */
export function renderConcealedCells(bytes, size) {
  const { grid, hidden } = paint(bytes, size);
  return grid.map((cells, row) =>
    cells
      .map((char, col) => (hidden[row][col] ? char : " "))
      .join("")
      .trimEnd(),
  );
}

/**
 * The background (`#rrggbb`, `indexed:n`, `null` for the default) and conceal
 * state a run of SGR parameters leaves.
 */
function nextStyle(current, params) {
  const values = params === "" ? [0] : params.split(/[;:]/u).map(Number);
  let { background, concealed } = current;
  for (let at = 0; at < values.length; at += 1) {
    const value = values[at];
    if (value === 0) {
      background = null;
      concealed = false;
    } else if (value === 49) {
      background = null;
    } else if (value === 28) {
      concealed = false;
    } else if (value === 8) {
      concealed = true;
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
  return { background, concealed };
}

function paint(bytes, size) {
  const text = typeof bytes === "string" ? bytes : new TextDecoder("utf-8").decode(bytes);
  const fill = (value) =>
    Array.from({ length: size.rows }, () => Array.from({ length: size.columns }, () => value));
  const grid = fill(" ");
  const backgrounds = fill(null);
  const hidden = fill(false);
  let style = { background: null, concealed: false };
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
        backgrounds[row][col] = style.background;
        hidden[row][col] = style.concealed;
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
      } else if (final === "C" && /^\d*$/u.test(params)) {
        col = Math.min(size.columns, col + Number(params || 1));
      } else if (final === "J" && params === "2") {
        for (let at = 0; at < size.rows; at += 1) {
          grid[at].fill(" ");
          backgrounds[at].fill(null);
          hidden[at].fill(false);
        }
      } else if (final === "m" && /^[\d;:]*$/u.test(params)) {
        style = nextStyle(style, params);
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
  return { grid, backgrounds, hidden };
}
