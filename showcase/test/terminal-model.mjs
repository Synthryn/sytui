const ESC = "\u001b";
const TEXT_DECODER = new TextDecoder();

/**
 * Replay bounded ANSI output into the cell grid a terminal would display.
 * This deliberately models screen state, not the output transcript.
 */
export function createTerminalModel(columns, rows, observer) {
  let width = checkedDimension(columns, "columns");
  let height = checkedDimension(rows, "rows");
  let primary = blankScreen(width, height);
  let alternate = blankScreen(width, height);
  let alternateActive = false;
  let lastAlternate = null;
  let column = 0;
  let row = 0;
  let savedCursor = { column: 0, row: 0 };
  let screenEraseCount = 0;
  let blankScreenCount = 0;
  let pendingEscape = "";
  const decoder = new TextDecoder();
  const paint = {
    foreground: "default",
    background: "default",
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strikethrough: false,
    underlineColor: "default",
    inverse: false,
  };

  function currentScreen() {
    return alternateActive ? alternate : primary;
  }

  function resize(nextColumns, nextRows) {
    const nextWidth = checkedDimension(nextColumns, "columns");
    const nextHeight = checkedDimension(nextRows, "rows");
    primary = resizeScreen(primary, nextWidth, nextHeight);
    alternate = resizeScreen(alternate, nextWidth, nextHeight);
    width = nextWidth;
    height = nextHeight;
    column = Math.min(column, width - 1);
    row = Math.min(row, height - 1);
  }

  function replay(value) {
    const text =
      pendingEscape + (typeof value === "string" ? value : decoder.decode(value, { stream: true }));
    pendingEscape = "";
    let index = 0;
    while (index < text.length) {
      const character = text[index];
      if (character === ESC) {
        if (text[index + 1] === undefined) {
          pendingEscape = text.slice(index);
          break;
        }
        if (text[index + 1] === "[") {
          let cursor = index + 2;
          let complete = false;
          while (cursor < text.length) {
            const code = text.charCodeAt(cursor);
            if (code >= 0x40 && code <= 0x7e) {
              applyCsi(text.slice(index + 2, cursor + 1));
              cursor += 1;
              complete = true;
              break;
            }
            cursor += 1;
          }
          if (!complete) {
            pendingEscape = text.slice(index);
            break;
          }
          index = cursor;
        } else {
          const escapeEnd = consumeEscape(text, index + 1);
          if (escapeEnd === null) {
            pendingEscape = text.slice(index);
            break;
          }
          index = escapeEnd;
        }
        continue;
      }
      if (character === "\n") {
        row = Math.min(height - 1, row + 1);
        column = 0;
        index += 1;
        continue;
      }
      if (character === "\r") {
        column = 0;
        index += 1;
        continue;
      }
      if (character === "\b") {
        column = Math.max(0, column - 1);
        index += 1;
        continue;
      }
      if (character === "\t") {
        column = Math.min(width - 1, column + (8 - (column % 8)));
        index += 1;
        continue;
      }
      const codePoint = text.codePointAt(index);
      if (codePoint === undefined) break;
      if (codePoint >= 0x20 && codePoint !== 0x7f) writeCharacter(String.fromCodePoint(codePoint));
      index += String.fromCodePoint(codePoint).length;
    }
  }

  function writeCharacter(character) {
    if (column >= width) {
      column = 0;
      row = Math.min(height - 1, row + 1);
    }
    const screen = currentScreen();
    const currentRow = screen[row];
    const widthInCells = characterCellWidth(character);
    if (currentRow !== undefined) {
      currentRow[column] = character;
      observeCell("write", row, column, character);
      if (widthInCells === 2 && column + 1 < width) currentRow[column + 1] = " ";
      if (widthInCells === 2 && column + 1 < width) observeCell("write", row, column + 1, " ");
    }
    column += widthInCells;
  }

  function replayPublication(value) {
    column = 0;
    row = 0;
    pendingEscape = "";
    replay(value);
  }

  function applyCsi(sequence) {
    const final = sequence.at(-1);
    if (final === undefined) return;
    const body = sequence.slice(0, -1);
    const privateMode = body.startsWith("?");
    const parameterText = privateMode ? body.slice(1) : body;
    const parameters = parameterText.length === 0 ? [] : parameterText.split(";");
    if (final === "m") {
      if (privateMode) throw new Error("unsupported terminal model private SGR");
      const values = parameters.map(parseSgrParameter);
      const sgrValues = values.length === 0 ? [0] : values;
      applySgr(sgrValues);
      observer?.onSgr?.(Object.freeze([...sgrValues]));
      return;
    }
    const values = parameters.map((parameter) => Number.parseInt(parameter || "0", 10));
    if (final === "h" || final === "l") {
      if (privateMode && values.some((value) => value === 47 || value === 1047 || value === 1049)) {
        if (final === "h") {
          alternate = blankScreen(width, height);
          alternateActive = true;
          column = 0;
          row = 0;
          observeEraseScreen(alternate);
        } else {
          if (alternateActive) lastAlternate = copyScreen(alternate);
          alternateActive = false;
          column = 0;
          row = 0;
        }
      }
      return;
    }
    if (final === "J") {
      const mode = values[0] ?? 0;
      if (mode === 2 || mode === 3) screenEraseCount += 1;
      eraseDisplay(mode);
      return;
    }
    if (final === "K") {
      eraseLine(values[0] ?? 0);
      return;
    }
    if (final === "H" || final === "f") {
      row = clamp((values[0] ?? 1) - 1, 0, height - 1);
      column = clamp((values[1] ?? 1) - 1, 0, width - 1);
      return;
    }
    if (final === "G" || final === "`") {
      column = clamp((values[0] ?? 1) - 1, 0, width - 1);
      return;
    }
    if (final === "d") {
      row = clamp((values[0] ?? 1) - 1, 0, height - 1);
      return;
    }
    if (final === "A" || final === "B" || final === "C" || final === "D") {
      const amount = values[0] || 1;
      if (final === "A") row = clamp(row - amount, 0, height - 1);
      if (final === "B") row = clamp(row + amount, 0, height - 1);
      if (final === "C") column = clamp(column + amount, 0, width - 1);
      if (final === "D") column = clamp(column - amount, 0, width - 1);
      return;
    }
    if (final === "E" || final === "F") {
      const amount = values[0] || 1;
      row = clamp(row + (final === "E" ? amount : -amount), 0, height - 1);
      column = 0;
      return;
    }
    if (final === "s") {
      savedCursor = { column, row };
      return;
    }
    if (final === "u") {
      column = savedCursor.column;
      row = savedCursor.row;
    }
  }

  function eraseDisplay(mode) {
    const screen = currentScreen();
    if (mode === 2 || mode === 3) {
      for (let currentRow = 0; currentRow < height; currentRow += 1) {
        screen[currentRow]?.fill(" ");
        observeCells("erase", currentRow, 0, width);
      }
      recordBlankScreen();
      return;
    }
    if (mode === 0) {
      for (let currentRow = row; currentRow < height; currentRow += 1) {
        const start = currentRow === row ? column : 0;
        screen[currentRow]?.fill(" ", start, width);
        observeCells("erase", currentRow, start, width);
      }
      recordBlankScreen();
      return;
    }
    if (mode === 1) {
      for (let currentRow = 0; currentRow <= row; currentRow += 1) {
        const end = currentRow === row ? column + 1 : width;
        screen[currentRow]?.fill(" ", 0, end);
        observeCells("erase", currentRow, 0, end);
      }
      recordBlankScreen();
    }
  }

  function eraseLine(mode) {
    const screenRow = currentScreen()[row];
    if (screenRow === undefined) return;
    if (mode === 0) {
      screenRow.fill(" ", column, width);
      observeCells("erase", row, column, width);
    } else if (mode === 1) {
      screenRow.fill(" ", 0, column + 1);
      observeCells("erase", row, 0, column + 1);
    } else if (mode === 2) {
      screenRow.fill(" ");
      observeCells("erase", row, 0, width);
    }
    recordBlankScreen();
  }

  function observeCell(kind, cellRow, cellColumn, character) {
    observer?.onCell?.(
      Object.freeze({
        kind,
        column: cellColumn,
        row: cellRow,
        character,
        style: Object.freeze({
          foreground: paint.foreground,
          background: paint.background,
          attributes: Object.freeze([
            ...(paint.bold ? ["bold"] : []),
            ...(paint.dim ? ["dim"] : []),
            ...(paint.italic ? ["italic"] : []),
            ...(paint.underline ? ["underline"] : []),
            ...(paint.strikethrough ? ["strikethrough"] : []),
            ...(paint.inverse ? ["inverse"] : []),
          ]),
          underlineColor: paint.underlineColor,
        }),
      }),
    );
  }

  function observeCells(kind, cellRow, start, end) {
    if (observer?.onCell === undefined) return;
    for (let cellColumn = start; cellColumn < end; cellColumn += 1) {
      observeCell(kind, cellRow, cellColumn, " ");
    }
  }

  function observeEraseScreen(screen) {
    if (observer?.onCell === undefined) return;
    for (let cellRow = 0; cellRow < screen.length; cellRow += 1) {
      observeCells("erase", cellRow, 0, width);
    }
  }

  function recordBlankScreen() {
    if (currentScreen().every((screenRow) => screenRow.every((character) => character === " ")))
      blankScreenCount += 1;
  }

  function applySgr(values) {
    const next = { ...paint };
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index];
      if (value === undefined) throw new Error("malformed terminal model SGR parameters");
      if (value === 0) {
        next.foreground = "default";
        next.background = "default";
        next.bold = false;
        next.dim = false;
        next.italic = false;
        next.underline = false;
        next.strikethrough = false;
        next.underlineColor = "default";
        next.inverse = false;
        next.conceal = false;
      } else if (value === 1) next.bold = true;
      else if (value === 2) next.dim = true;
      else if (value === 3) next.italic = true;
      else if (value === 4) next.underline = true;
      else if (value === 7) next.inverse = true;
      else if (value === 9) next.strikethrough = true;
      // Concealed text sits under a Kitty image; the model keeps the characters.
      else if (value === 8) next.conceal = true;
      else if (value === 28) next.conceal = false;
      else if (value === 22) {
        next.bold = false;
        next.dim = false;
      } else if (value === 23) next.italic = false;
      else if (value === 24) next.underline = false;
      else if (value === 27) next.inverse = false;
      else if (value === 29) next.strikethrough = false;
      else if (value === 59) next.underlineColor = "default";
      else if (value === 39) next.foreground = "default";
      else if (value === 49) next.background = "default";
      else if (value >= 30 && value <= 37) next.foreground = ansiColor(value - 30);
      else if (value >= 40 && value <= 47) next.background = ansiColor(value - 40);
      else if (value >= 90 && value <= 97) next.foreground = ansiColor(value - 90 + 8);
      else if (value >= 100 && value <= 107) next.background = ansiColor(value - 100 + 8);
      else if (value === 38 || value === 48 || value === 58) {
        const mode = values[index + 1];
        if (mode === 5) {
          const color = ansiColor(values[index + 2]);
          if (color === undefined) {
            throw new Error("malformed terminal model SGR indexed color");
          }
          if (value === 38) next.foreground = color;
          else if (value === 48) next.background = color;
          else next.underlineColor = color;
          index += 2;
          continue;
        }
        if (mode === 2) {
          const color = ansiTruecolor(values[index + 2], values[index + 3], values[index + 4]);
          if (color === undefined) throw new Error("malformed terminal model SGR truecolor");
          if (value === 38) next.foreground = color;
          else if (value === 48) next.background = color;
          else next.underlineColor = color;
          index += 4;
          continue;
        }
        throw new Error(`unsupported terminal model SGR color mode: ${String(mode)}`);
      } else {
        throw new Error(`unsupported terminal model SGR parameter: ${value}`);
      }
    }
    Object.assign(paint, next);
  }

  return {
    get dimensions() {
      return { columns: width, rows: height };
    },
    get screenEraseCount() {
      return screenEraseCount;
    },
    get blankScreenCount() {
      return blankScreenCount;
    },
    replay,
    replayPublication,
    resize,
    resetBlankScreenCount() {
      blankScreenCount = 0;
    },
    snapshot() {
      return copyScreen(currentScreen());
    },
    finalSnapshot() {
      return copyScreen(lastAlternate ?? currentScreen());
    },
  };
}

export function frameRows(frame) {
  const rows = blankScreen(frame.columns, frame.rows);
  for (const span of frame.spans) {
    const characters = Array.from(span.text);
    const screenRow = rows[span.row];
    if (screenRow === undefined) continue;
    for (let offset = 0; offset < span.width; offset += 1) {
      screenRow[span.column + offset] = characters[offset] ?? " ";
    }
  }
  return rows.map((row) => row.join(""));
}

export function frameText(frame) {
  return frameRows(frame).join("\n");
}

export function countScreenErases(value) {
  const text = typeof value === "string" ? value : TEXT_DECODER.decode(value);
  const escape = String.fromCodePoint(0x1b);
  return [...text.matchAll(new RegExp(`${escape}\\[(?:\\?[^m]*?)?[23]J`, "gu"))].length;
}

function parseSgrParameter(parameter) {
  if (!/^\d*$/u.test(parameter)) throw new Error("malformed terminal model SGR parameter");
  const value = Number(parameter || "0");
  if (!Number.isSafeInteger(value)) throw new Error("malformed terminal model SGR parameter");
  return value;
}

function ansiColor(index) {
  if (!Number.isSafeInteger(index) || index < 0 || index > 255) return undefined;
  const colors = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "bright-black",
    "bright-red",
    "bright-green",
    "bright-yellow",
    "bright-blue",
    "bright-magenta",
    "bright-cyan",
    "bright-white",
  ];
  return colors[index] ?? `ansi256:${String(index)}`;
}

function ansiTruecolor(red, green, blue) {
  if ([red, green, blue].some((value) => !Number.isSafeInteger(value) || value < 0 || value > 255))
    return undefined;
  return `truecolor:${[red, green, blue].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function consumeEscape(text, index) {
  const next = text[index];
  if (next === "[") {
    let cursor = index + 1;
    while (cursor < text.length) {
      const code = text.charCodeAt(cursor);
      cursor += 1;
      if (code >= 0x40 && code <= 0x7e) {
        return cursor;
      }
    }
    return null;
  }
  if (next === "]") return consumeStringControl(text, index + 1);
  if (next === "P" || next === "^" || next === "_") return consumeStringControl(text, index + 1);
  return Math.min(text.length, index + 1);
}

function consumeStringControl(text, index) {
  let cursor = index;
  while (cursor < text.length) {
    if (text[cursor] === "\u0007") return cursor + 1;
    if (text[cursor] === ESC && text[cursor + 1] === "\\") return cursor + 2;
    cursor += 1;
  }
  return null;
}

function checkedDimension(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`invalid terminal ${label}`);
  return value;
}

function blankScreen(columns, rows) {
  return Array.from({ length: rows }, () => Array(columns).fill(" "));
}

function resizeScreen(screen, columns, rows) {
  return Array.from({ length: rows }, (_, row) => {
    const next = Array(columns).fill(" ");
    const previous = screen[row];
    if (previous !== undefined)
      next.splice(0, Math.min(previous.length, columns), ...previous.slice(0, columns));
    return next;
  });
}

function copyScreen(screen) {
  return screen.map((row) => [...row].join(""));
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function characterCellWidth(character) {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff01 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6))
    ? 2
    : 1;
}
