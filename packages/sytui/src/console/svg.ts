import { shownRect } from "./elements-clip.ts";
import type { Page, PageElement } from "./elements-tree.ts";
import { CONSOLE_LIMITS } from "./schema.ts";
import type { ScreenCells, ScreenGlyph } from "./screen-cells.ts";
import { boxes } from "./svg-boxes.ts";
import { styleReader, type CellStyle } from "./svg-style.ts";
import { escapeXml, scaled, tag, type Cell } from "./svg-tag.ts";

/** The size of a cell where the terminal has not told it. */
const USUAL_CELL = { width: 8, height: 16 };
/** Room for the text rows and the other fields of the same answer. */
const RESERVED_BYTES = 262_144;
const GROUND = "#000000";
const INK = "#ffffff";

/** The size of a cell in pixels, as the last frame was laid out. */
export function cellOf({ commit }: Pick<Page, "commit">): Cell | null {
  const box = commit.geometry?.placements.find(({ pixelBox }) => pixelBox !== undefined)?.pixelBox;
  return box === undefined ? null : { width: box.cellWidth, height: box.cellHeight };
}

/** The coloured ground, one box for cells of one colour side by side. */
function grounds(
  { columns, rows, cells }: ScreenCells,
  styleOf: (styleId: string) => CellStyle,
  cell: Cell,
): string {
  const parts: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    let start = 0;
    let color: string | null = null;
    for (let column = 0; column <= columns; column += 1) {
      const own = column === columns ? undefined : cells[row * columns + column];
      const next = own === undefined ? null : styleOf(own.styleId).background;
      if (next === color && column < columns) continue;
      if (color !== null) {
        const attributes = {
          x: start * cell.width,
          y: row * cell.height,
          width: (column - start) * cell.width,
          height: cell.height,
          fill: color,
        };
        parts.push(`${tag("rect", attributes)}/>`);
      }
      start = column;
      color = next;
    }
  }
  return parts.join("");
}

/** Letters every font has, in one cell or, in a proportional font, several in one. */
const SIMPLE = /^[ -~\u00A1-\u00AC\u00AE-\u024F\u2010-\u2027]+$/u;

/**
 * Pieces of text of one style, so that the picture does not name each letter; wide text goes
 * alone. Of two blanks XML keeps one, so a piece ends there.
 */
function pieces(glyphs: readonly ScreenGlyph[]): ScreenGlyph[] {
  const all: ScreenGlyph[] = [];
  let open = false;
  for (const glyph of glyphs) {
    const simple = glyph.rows === 1 && SIMPLE.test(glyph.text);
    const last = all.at(-1);
    const follows =
      open &&
      simple &&
      last !== undefined &&
      last.row === glyph.row &&
      last.column + last.width === glyph.column &&
      last.styleId === glyph.styleId &&
      !(last.text.endsWith(" ") && glyph.text.startsWith(" "));
    if (follows) {
      all[all.length - 1] = {
        ...last,
        text: last.text + glyph.text,
        width: last.width + glyph.width,
      };
    } else if (glyph.text.trim() === "") {
      open = false;
      continue;
    } else all.push(glyph);
    open = simple;
  }
  // A blank at the end has no width in XML, so the rest would be stretched over it.
  return all.map((piece) =>
    piece.text.endsWith(" ") && piece.width > 1
      ? { ...piece, text: piece.text.trimEnd(), width: piece.width - 1 }
      : piece,
  );
}

/** Whether the letters have widths of their own: then a cell holds more than one of them. */
const isProportional = (glyphs: readonly ScreenGlyph[]): boolean =>
  glyphs.some(({ text, width, rows }) => rows === 1 && SIMPLE.test(text) && text.length > width);

function textOf(run: ScreenGlyph, style: CellStyle, cell: Cell): string {
  const lines = [style.underline ? "underline" : "", style.struck ? "line-through" : ""];
  const attributes = {
    x: run.column * cell.width,
    y: (run.row + 0.8 * run.rows) * cell.height,
    fill: style.foreground ?? INK,
    // Whatever the font, a piece ends where its cells do.
    textLength: run.text.length > 1 ? run.width * cell.width : null,
    lengthAdjust: run.text.length > 1 ? "spacingAndGlyphs" : null,
    "font-size": run.rows === 1 ? null : cell.height * 0.8 * run.rows,
    "font-weight": style.bold ? "bold" : null,
    "font-style": style.italic ? "italic" : null,
    "text-decoration": lines.filter((line) => line !== "").join(" ") || null,
    opacity: style.dim ? 0.5 : null,
  };
  return `${tag("text", attributes)}>${escapeXml(run.text)}</text>`;
}

interface PictureFile {
  readonly prefix: string;
  readonly bytes: Uint8Array;
}

/** The file of a picture, where the app has one this format can hold. */
function fileOf({ instance }: PageElement): PictureFile | null {
  const bytes = instance.props["image.source"];
  if (!(bytes instanceof Uint8Array) || instance.props["image.crop"] !== undefined) return null;
  const type = bytes[0] === 0x89 && bytes[1] === 0x50 ? "png" : bytes[0] === 0xff ? "jpeg" : null;
  return type === null ? null : { prefix: `data:image/${type};base64,`, bytes };
}

function encoded({ prefix, bytes: { buffer, byteOffset, byteLength } }: PictureFile): string {
  return prefix + Buffer.from(buffer, byteOffset, byteLength).toString("base64");
}

/** The length of `encoded`, which neither XML nor JSON makes longer. */
const encodedLength = ({ prefix, bytes }: PictureFile): number =>
  prefix.length + 4 * Math.ceil(bytes.byteLength / 3);

const FITS: Readonly<Record<string, string>> = {
  fill: "none",
  cover: "xMidYMid slice",
};

/** What a picture is drawn from; null draws a box with its name. */
type Address = (file: PictureFile) => string | null;

/** The pictures of the page; one without a file is a box with its name too. */
function pictures(page: Page, cell: Cell, addressOf: Address): string {
  const parts: string[] = [];
  for (const element of page.elements) {
    const { props } = element.instance;
    const shown = shownRect(element.placement);
    if (props["image.source"] === undefined || shown === null) continue;
    const file = fileOf(element);
    const href = file === null ? null : addressOf(file);
    if (href === null) {
      const alt = props["image.alt"];
      const name = page.clean(typeof alt === "string" && alt !== "" ? alt : "picture");
      const { x, y, height } = scaled(shown, cell);
      parts.push(
        `${tag("rect", { ...scaled(shown, cell), fill: "none", stroke: "#808080" })}/>`,
        `${tag("text", { x: x + 4, y: y + height / 2, fill: "#808080" })}>${escapeXml(name)}</text>`,
      );
      continue;
    }
    const fit = props["image.fit"];
    const id = `picture-${element.id}`;
    parts.push(
      `${tag("clipPath", { id })}>${tag("rect", scaled(shown, cell))}/></clipPath>`,
      `${tag("image", {
        ...scaled(element.placement.rect, cell),
        preserveAspectRatio: FITS[typeof fit === "string" ? fit : ""] ?? "xMidYMid meet",
        "clip-path": `url(#${id})`,
        href,
      })}/>`,
    );
  }
  return parts.join("");
}

function picture(page: Page, screen: ScreenCells, cell: Cell, body: string, note: string): string {
  const width = screen.columns * cell.width;
  const height = screen.rows * cell.height;
  const root = {
    xmlns: "http://www.w3.org/2000/svg",
    width,
    height,
    viewBox: `0 0 ${String(width)} ${String(height)}`,
    "font-family": isProportional(screen.glyphs) ? "sans-serif" : "monospace",
    "font-size": cell.height * 0.8,
  };
  const size = `${String(screen.columns)} columns, ${String(screen.rows)} rows`;
  return `${tag("svg", root)}><title>${size}, frame ${escapeXml(page.commit.frame ?? page.commit.transaction)}</title><desc>${note}</desc>${tag("rect", { width, height, fill: GROUND })}/>${body}</svg>`;
}

const NOTE =
  "An approximate picture: the text and colours of the cells. Fonts, rounded corners, shadows and gradients can look different in the terminal.";

/** Whether an answer can hold `svg`, which JSON makes longer, and `more` bytes. */
const fits = (svg: string, more = 0): boolean =>
  Buffer.byteLength(JSON.stringify(svg)) + more <= CONSOLE_LIMITS.answerBytes - RESERVED_BYTES;

/** An approximate picture of the screen; one that says so when it would be too large to send. */
export function screenSvg(page: Page, screen: ScreenCells): string {
  const cell = cellOf(page) ?? USUAL_CELL;
  const styleOf = styleReader();
  const ground = grounds(screen, styleOf, cell);
  const text = pieces(screen.glyphs)
    .map((run) => textOf(run, styleOf(run.styleId), cell))
    .join("");
  // On the other route the picture is drawn in the cells already.
  const graphics = page.view.session()?.terminalObservation?.()?.paintedBackend === "kitty";
  const under = (graphics ? boxes(page, cell) : "") + ground;
  const draw = (addressOf: Address, note: string): string =>
    picture(
      page,
      screen,
      cell,
      under + (graphics ? pictures(page, cell, addressOf) : "") + text,
      note,
    );
  // The files are measured first: encoding many large ones would hold up the app for nothing.
  let files = 0;
  const empty = draw((file) => {
    files += encodedLength(file);
    return "";
  }, NOTE);
  if (fits(empty, files)) return files === 0 ? empty : draw(encoded, NOTE);
  const named = draw(
    () => null,
    `${NOTE} The app's pictures are too large to send and only named.`,
  );
  if (fits(named)) return named;
  const message = "The picture of this screen is too large to send.";
  const line = tag("text", { x: cell.width, y: cell.height * 2, fill: INK });
  return picture(page, screen, cell, `${line}>${message}</text>`, message);
}
