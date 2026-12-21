const BEGIN_SYNCHRONIZED = "\u001b[?2026h";
const CLEAR_SCREEN = "\u001b[2J";

/**
 * The background SGR a frame paints its first cell with, or "" for the terminal default. Rows the
 * footer scrolls in or frees take it, so they match the painted canvas instead of the terminal's
 * own colour. Only a complete frame (one that opens by clearing the screen) is read; other frames
 * return `undefined`.
 */
export function completeFrameBackground(frame: Uint8Array): string | undefined {
  let text = new TextDecoder().decode(frame.subarray(0, 4096));
  if (text.startsWith(BEGIN_SYNCHRONIZED)) text = text.slice(BEGIN_SYNCHRONIZED.length);
  if (!text.startsWith(CLEAR_SCREEN)) return undefined;
  let background: string[] = [];
  const escape = new RegExp(
    String.raw`\u001b\[([0-9;:?]*)([\u0040-\u007e])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b.`,
    "gy",
  );
  let position = CLEAR_SCREEN.length;
  while (position < text.length) {
    escape.lastIndex = position;
    const match = escape.exec(text);
    if (match === null) {
      // A control byte is skipped; anything else is a printed cell, so the background is settled.
      if (text.charCodeAt(position) >= 0x20) break;
      position += 1;
      continue;
    }
    position = escape.lastIndex;
    if (match[2] === "m") background = foldSgr(match[1] ?? "", background);
  }
  return background.length === 0 ? "" : `\u001b[${background.join(";")}m`;
}

function foldSgr(parameters: string, background: string[]): string[] {
  const tokens = parameters.split(";");
  let result = background;
  for (let index = 0; index < tokens.length; index += 1) {
    const code = Number(tokens[index] || 0);
    if (code === 0 || code === 49) result = [];
    else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) result = [`${code}`];
    else if (code === 48 || code === 38) {
      const count = tokens[index + 1] === "2" ? 4 : 2;
      if (code === 48) result = tokens.slice(index, index + 1 + count);
      index += count;
    }
  }
  return result;
}
