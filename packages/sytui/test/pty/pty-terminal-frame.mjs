import { graphemeMetrics, graphemeSegments } from "../../dist/controllers/text-input-graphemes.js";

export function renderTerminalOutput(value, columns = 80, rows = 24) {
  return renderTerminalScreen(value, columns, rows)
    .map((line) => line.trimEnd())
    .join("\n");
}

export function renderTerminalFrame(value, viewport) {
  return parseTerminalFrame(value, viewport, true);
}

export function renderTerminalScreen(value, columns, rows) {
  return parseTerminalFrame(value, { columns, rows }, false).screen;
}

export function parseTerminalFrame(value, viewport, enforceBounds) {
  const { columns, rows } = viewport;
  if (!Number.isSafeInteger(columns) || columns <= 0) {
    throw new Error("terminal viewport columns must be a positive integer");
  }
  if (!Number.isSafeInteger(rows) || rows <= 0) {
    throw new Error("terminal viewport rows must be a positive integer");
  }
  const cells = new Map();
  const cursorExtent = createObservedExtent();
  const writeExtent = createObservedExtent();
  let row = 0;
  let column = 0;
  observeExtent(cursorExtent, row, column);
  let state = "ground";
  let sequence = "";

  const moveCursor = (nextRow, nextColumn, operation = "cursor") => {
    if (enforceBounds) {
      assertViewportCoordinate(operation, nextRow, nextColumn, viewport);
    } else {
      nextRow = Math.max(0, Math.min(rows - 1, nextRow));
      nextColumn = Math.max(0, Math.min(columns - 1, nextColumn));
    }
    row = nextRow;
    column = nextColumn;
    observeExtent(cursorExtent, row, column);
  };

  const writeCharacter = (character, width) => {
    if (enforceBounds) {
      assertViewportSpan("write", row, column, width, viewport);
    } else if (row < 0 || row >= rows || column < 0 || column + width > columns) {
      return;
    }
    let line = cells.get(row);
    if (line === undefined) {
      line = new Map();
      cells.set(row, line);
    }
    line.set(column, character);
    for (let offset = 1; offset < width; offset += 1) line.set(column + offset, "");
    observeExtent(writeExtent, row, column, width);
    column += width;
    if (!enforceBounds) column = Math.min(columns - 1, column);
  };

  const clearScreen = () => cells.clear();
  const clearBelow = () => {
    clearLine();
    for (const line of [...cells.keys()]) if (line > row) cells.delete(line);
  };
  const clearLine = () => {
    if (row < 0 || row >= rows || column >= columns) return;
    const line = cells.get(row);
    if (line === undefined) return;
    for (let index = column; index < columns; index += 1) line.delete(index);
  };

  for (const { text: character } of graphemeSegments(value)) {
    const code = character.codePointAt(0);
    if (code === undefined) continue;
    if (state === "ground") {
      if (code === 0x1b) {
        state = "escape";
      } else if (code === 0x0d) {
        moveCursor(row, 0);
      } else if (code === 0x0a) {
        moveCursor(row + 1, Math.min(column, columns - 1));
      } else if (code === 0x08) {
        moveCursor(row, Math.max(0, column - 1));
      } else if (code >= 0x20 && code !== 0x7f) {
        writeCharacter(character, terminalGraphemeWidth(character));
      }
      continue;
    }
    if (state === "escape") {
      if (character === "[") {
        state = "csi";
        sequence = "";
      } else if (character === "]") {
        state = "osc";
      } else {
        state = "ground";
      }
      continue;
    }
    if (state === "osc") {
      if (code === 0x07) state = "ground";
      else if (code === 0x1b) state = "osc-escape";
      continue;
    }
    if (state === "osc-escape") {
      state = character === "\\" ? "ground" : "osc";
      continue;
    }
    if (code >= 0x40 && code <= 0x7e) {
      applyCsi(sequence, character, row, column, moveCursor, clearScreen, clearLine, clearBelow);
      state = "ground";
      sequence = "";
    } else {
      sequence += character;
    }
  }
  return {
    viewport: Object.freeze({ columns, rows }),
    screen: renderSparseScreen(cells, columns, rows),
    observed: Object.freeze({
      cursor: finalizeObservedExtent(cursorExtent),
      writes: finalizeObservedExtent(writeExtent),
    }),
  };
}

export function renderSparseScreen(cells, columns, rows) {
  return Array.from({ length: rows }, (_, row) => {
    const line = Array(columns).fill(" ");
    for (const [column, character] of cells.get(row) ?? []) line[column] = character;
    return line.join("");
  });
}

export function applyCsi(
  sequence,
  final,
  row,
  column,
  moveCursor,
  clearScreen,
  clearLine,
  clearBelow,
) {
  const privateMarker = sequence.startsWith("?") ? "?" : "";
  const parameters = sequence.slice(privateMarker.length).split(";");
  const value = (index, fallback) => {
    const parsed = Number.parseInt(parameters[index] ?? "", 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
  };
  if (final === "H" || final === "f") {
    moveCursor(value(0, 1) - 1, value(1, 1) - 1);
  } else if (final === "G" || final === "`") {
    moveCursor(row, value(0, 1) - 1);
  } else if (final === "d") {
    moveCursor(value(0, 1) - 1, column);
  } else if (final === "C" || final === "a") {
    moveCursor(row, column + value(0, 1));
  } else if (final === "D") {
    moveCursor(row, Math.max(0, column - value(0, 1)));
  } else if (final === "J" && (sequence === "2" || sequence === "3" || sequence === "?2")) {
    clearScreen();
  } else if (final === "J" && (sequence === "" || sequence === "0")) {
    clearBelow();
  } else if (final === "K") {
    clearLine();
  }
}

export function createObservedExtent() {
  return { count: 0, minRow: null, minColumn: null, maxRow: null, maxColumn: null };
}

export function observeExtent(extent, row, column, width = 1) {
  extent.count += 1;
  extent.minRow = extent.minRow === null ? row : Math.min(extent.minRow, row);
  extent.minColumn = extent.minColumn === null ? column : Math.min(extent.minColumn, column);
  extent.maxRow = extent.maxRow === null ? row : Math.max(extent.maxRow, row);
  const lastColumn = column + width - 1;
  extent.maxColumn =
    extent.maxColumn === null ? lastColumn : Math.max(extent.maxColumn, lastColumn);
}

export function finalizeObservedExtent(extent) {
  return Object.freeze({ ...extent });
}

export function assertViewportCoordinate(operation, row, column, viewport) {
  assertViewportSpan(operation, row, column, 1, viewport);
}

export function assertViewportSpan(operation, row, column, width, viewport) {
  if (
    !Number.isSafeInteger(row) ||
    !Number.isSafeInteger(column) ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    row < 0 ||
    row >= viewport.rows ||
    column < 0 ||
    column + width > viewport.columns
  ) {
    throw new Error(
      `terminal ${operation} is outside active viewport ${viewport.columns}x${viewport.rows}: ${
        row + 1
      };${column + 1}`,
    );
  }
}

export function terminalGraphemeWidth(value) {
  return graphemeMetrics(value).widths[0] ?? 1;
}
