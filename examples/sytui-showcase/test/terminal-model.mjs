const ESC = "\u001b";
const TEXT_DECODER = new TextDecoder();

/**
 * Replay bounded ANSI output into the cell grid a terminal would display.
 * This deliberately models screen state, not the output transcript.
 */
export function createTerminalModel(columns, rows) {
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
    if (currentRow !== undefined) currentRow[column] = character;
    column += 1;
  }

  function writeAt(targetRow, targetColumn, text) {
    const screenRow = currentScreen()[targetRow];
    if (screenRow === undefined) return;
    for (const [offset, character] of Array.from(text).entries()) {
      const position = targetColumn + offset;
      if (position < width) screenRow[position] = character;
    }
  }

  function replayPublication(value, spans, frame) {
    const output = typeof value === "string" ? new TextEncoder().encode(value) : value;
    const expectedRows = frameRows(frame);
    if (frame.columns !== width || frame.rows !== height) {
      throw new RangeError("native frame dimensions do not match the terminal model");
    }
    for (const [targetRow, expected] of expectedRows.entries()) {
      const screenRow = currentScreen()[targetRow];
      if (screenRow === undefined) continue;
      for (let targetColumn = 0; targetColumn < expected.length; targetColumn += 1) {
        if (expected[targetColumn] === " ") screenRow[targetColumn] = " ";
      }
    }
    recordBlankScreen();
    for (const span of spans) {
      if (span.start < 0 || span.end > output.byteLength || span.start >= span.end) {
        throw new RangeError("native ANSI span is outside the publication");
      }
      const text = stripAnsi(TEXT_DECODER.decode(output.subarray(span.start, span.end)));
      writeAt(span.row, span.column, text);
      recordBlankScreen();
    }
  }

  function applyCsi(sequence) {
    const final = sequence.at(-1);
    if (final === undefined) return;
    const body = sequence.slice(0, -1);
    const privateMode = body.startsWith("?");
    const parameterText = privateMode ? body.slice(1) : body;
    const parameters = parameterText.length === 0 ? [] : parameterText.split(";");
    const values = parameters.map((parameter) => Number.parseInt(parameter || "0", 10));
    if (final === "h" || final === "l") {
      if (privateMode && values.some((value) => value === 47 || value === 1047 || value === 1049)) {
        if (final === "h") {
          alternate = blankScreen(width, height);
          alternateActive = true;
          column = 0;
          row = 0;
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
      for (const screenRow of screen) screenRow.fill(" ");
      recordBlankScreen();
      return;
    }
    if (mode === 0) {
      for (let currentRow = row; currentRow < height; currentRow += 1) {
        const start = currentRow === row ? column : 0;
        screen[currentRow]?.fill(" ", start);
      }
      recordBlankScreen();
      return;
    }
    if (mode === 1) {
      for (let currentRow = 0; currentRow <= row; currentRow += 1) {
        const end = currentRow === row ? column + 1 : width;
        screen[currentRow]?.fill(" ", 0, end);
      }
      recordBlankScreen();
    }
  }

  function eraseLine(mode) {
    const screenRow = currentScreen()[row];
    if (screenRow === undefined) return;
    if (mode === 0) screenRow.fill(" ", column);
    else if (mode === 1) screenRow.fill(" ", 0, column + 1);
    else if (mode === 2) screenRow.fill(" ");
    recordBlankScreen();
  }

  function recordBlankScreen() {
    if (currentScreen().every((screenRow) => screenRow.every((character) => character === " ")))
      blankScreenCount += 1;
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

function stripAnsi(value) {
  const escape = String.fromCodePoint(0x1b);
  const bell = String.fromCodePoint(0x7);
  const controls = new RegExp(
    `[${String.fromCodePoint(0)}-${String.fromCodePoint(8)}${String.fromCodePoint(11)}${String.fromCodePoint(12)}${String.fromCodePoint(14)}-${String.fromCodePoint(31)}${String.fromCodePoint(127)}]`,
    "gu",
  );
  return value
    .replace(new RegExp(`${escape}\\][^${bell}]*(?:${bell}|${escape}\\\\)`, "gu"), "")
    .replace(new RegExp(`${escape}\\[[0-?]*[ -/]*[@-~]`, "gu"), "")
    .replace(new RegExp(`${escape}[()][0-2A-Z]`, "gu"), "")
    .replace(controls, "");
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
  if (next === "P" || next === "^") return consumeStringControl(text, index + 1);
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
