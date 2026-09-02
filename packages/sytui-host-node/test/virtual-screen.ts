export interface VirtualScreenSnapshot {
  readonly rows: readonly string[];
  readonly cursor: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
  }>;
}

export interface VirtualScreen {
  apply(bytes: Uint8Array): void;
  snapshot(): VirtualScreenSnapshot;
}

export function createVirtualScreen(columns: number, rows: number): VirtualScreen {
  if (!Number.isSafeInteger(columns) || columns <= 0)
    throw new RangeError("columns must be positive");
  if (!Number.isSafeInteger(rows) || rows <= 0) throw new RangeError("rows must be positive");

  const cells = Array.from({ length: rows }, () => Array.from({ length: columns }, () => " "));
  const decoder = new TextDecoder();
  let pending = "";
  let cursorColumn = 0;
  let cursorRow = 0;
  let cursorVisible = true;

  const apply = (bytes: Uint8Array): void => {
    pending += decoder.decode(bytes, { stream: true });
    let index = 0;
    while (index < pending.length) {
      const character = pending[index];
      const code = character?.codePointAt(0);
      if (character === "\u001b") {
        const next = applyEscape(pending, index + 1);
        if (next === null) break;
        index = next;
        continue;
      }
      if (code === 0x9b) {
        const next = applyCsi(pending, index + 1);
        if (next === null) break;
        index = next;
        continue;
      }
      if (code === 0x9d || code === 0x90 || code === 0x9f || code === 0x98 || code === 0x9e) {
        const next = skipString(pending, index + 1, code === 0x9d);
        if (next === null) break;
        index = next;
        continue;
      }
      if (character === "\n") {
        cursorColumn = 0;
        cursorRow = Math.min(rows - 1, cursorRow + 1);
        index += 1;
        continue;
      }
      if (character === "\r") {
        cursorColumn = 0;
        index += 1;
        continue;
      }
      if (character >= " " && character !== "\u007f") {
        if (cursorColumn < columns) cells[cursorRow][cursorColumn] = character;
        cursorColumn = Math.min(columns, cursorColumn + 1);
      }
      index += 1;
    }
    pending = pending.slice(index);
  };

  const applyEscape = (text: string, start: number): number | null => {
    const kind = text[start];
    if (kind === undefined) return null;
    if (kind === "[") return applyCsi(text, start + 1);
    if (kind === "]") return skipString(text, start + 1, true);
    if (kind === "P" || kind === "_" || kind === "X" || kind === "^") {
      return skipString(text, start + 1, false);
    }
    return Math.min(text.length, start + 1);
  };

  const applyCsi = (text: string, start: number): number | null => {
    let end = start;
    while (end < text.length) {
      const code = text.charCodeAt(end);
      if (code >= 0x40 && code <= 0x7e) break;
      end += 1;
    }
    if (end >= text.length) return null;
    const final = text[end];
    const payload = text.slice(start, end);
    const privateMode = payload.startsWith("?");
    const parameters = parseParameters(privateMode ? payload.slice(1) : payload);
    if (final === "J" && parameters[0] === 2) {
      for (const row of cells) row.fill(" ");
    } else if (final === "K") {
      const mode = parameters[0] ?? 0;
      if (mode === 0) cells[cursorRow].fill(" ", cursorColumn);
      else if (mode === 1) cells[cursorRow].fill(" ", 0, cursorColumn + 1);
      else if (mode === 2) cells[cursorRow].fill(" ");
    } else if (final === "H" || final === "f") {
      cursorRow = clamp((parameters[0] ?? 1) - 1, 0, rows - 1);
      cursorColumn = clamp((parameters[1] ?? 1) - 1, 0, columns - 1);
    } else if (privateMode && final === "h" && parameters[0] === 25) {
      cursorVisible = true;
    } else if (privateMode && final === "l" && parameters[0] === 25) {
      cursorVisible = false;
    }
    return end + 1;
  };

  return Object.freeze({
    apply,
    snapshot(): VirtualScreenSnapshot {
      return Object.freeze({
        rows: Object.freeze(cells.map((row) => row.join(""))),
        cursor: Object.freeze({ column: cursorColumn, row: cursorRow, visible: cursorVisible }),
      });
    },
  });
}

function skipString(text: string, start: number, bellTerminated: boolean): number | null {
  let index = start;
  while (index < text.length) {
    if (bellTerminated && text[index] === "\u0007") return index + 1;
    if (text[index] === "\u001b" && text[index + 1] === "\\") return index + 2;
    if (text.charCodeAt(index) === 0x9c) return index + 1;
    index += 1;
  }
  return null;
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
