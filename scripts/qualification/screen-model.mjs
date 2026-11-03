// Minimal cell screen for cell-route goldens: absolute cursor addressing,
// printable text, erase-display, and nothing else. Colors, modes, OSC and APC
// are parsed and discarded. Enough for hosts that address every cell with CUP.
const ESC = 0x1b;

/**
 * @param {Uint8Array | string} bytes
 * @param {{ columns: number, rows: number }} size
 * @returns {string[]} one string per row, right-trimmed
 */
export function renderCells(bytes, size) {
  const text = typeof bytes === "string" ? bytes : new TextDecoder("utf-8").decode(bytes);
  const grid = Array.from({ length: size.rows }, () =>
    Array.from({ length: size.columns }, () => " "),
  );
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
  return grid.map((cells) => cells.join("").trimEnd());
}
