import { unicodeProfileCellWidth } from "../core/unicode-profile.ts";
import { frameOf } from "./elements.ts";
import type { Page } from "./elements-tree.ts";
import { CONSOLE_VERSION, type ScreenRecord } from "./schema.ts";
import { readCells, type ScreenCells } from "./screen-cells.ts";
import { screenSvg } from "./svg.ts";

/** One string per row, blanks where nothing is drawn and none at the end. */
function screenText(page: Page, { rows, glyphs }: ScreenCells): readonly string[] {
  const profile = page.commit.nativeFrame?.unicodeProfile;
  const lines = Array.from({ length: rows }, () => "");
  const used = Array.from({ length: rows }, () => 0);
  for (const { row, column, width, text } of glyphs) {
    const line = lines[row];
    const from = used[row];
    if (line === undefined || from === undefined) continue;
    const own = profile === undefined ? width : unicodeProfileCellWidth(text, profile);
    // Text of double size takes more cells than its characters do.
    lines[row] = line + " ".repeat(Math.max(0, column - from)) + text;
    used[row] = column + Math.min(own, width);
  }
  return lines.map((line) => line.trimEnd());
}

/** The screen as text, and as a picture where asked for; null once the engine dropped the frame. */
export function screenRecord(page: Page, withSvg: boolean): ScreenRecord | null {
  const cells = readCells(page);
  if (cells === null) return null;
  return {
    v: CONSOLE_VERSION,
    type: "screen",
    frame: frameOf(page),
    text: screenText(page, cells),
    svg: withSvg ? screenSvg(page, cells) : null,
  };
}
