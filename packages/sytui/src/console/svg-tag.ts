/** What stands for the terminal's own colour of text and lines. */
export const INK = "#ffffff";

/** Text as XML may hold it, also between quotes. */
export function escapeXml(text: string): string {
  return text
    .toWellFormed()
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** A tag without its end; an attribute that is null is left out. */
export const tag = (
  name: string,
  attributes: Readonly<Record<string, string | number | null>>,
): string =>
  `<${name}${Object.entries(attributes)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
    .join("")}`;

export interface Cell {
  readonly width: number;
  readonly height: number;
}

/** A box of cells in pixels. */
export const scaled = (
  {
    column,
    row,
    width,
    height,
  }: { readonly column: number; readonly row: number } & Readonly<Cell>,
  cell: Cell,
): Record<"x" | "y" | "width" | "height", number> => ({
  x: column * cell.width,
  y: row * cell.height,
  width: width * cell.width,
  height: height * cell.height,
});
