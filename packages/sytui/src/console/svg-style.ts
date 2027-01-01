import { cssColor } from "../core/palette-css.ts";

/** How a cell is drawn; a null colour is the terminal's own. */
export interface CellStyle {
  readonly foreground: string | null;
  readonly background: string | null;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly struck: boolean;
}

/** Of `#rrggbb`, or of `rgb(r,g,b)` as a colour of the terminal's palette is told. */
const channels = (color: string): readonly number[] =>
  color.startsWith("#")
    ? [1, 3, 5].map((from) => Number.parseInt(color.slice(from, from + 2), 16))
    : (color.match(/\d+/gu) ?? []).map(Number);

/** How far two colours lie from each other in red, green and blue. */
export function apart(one: string, other: string): number {
  const against = channels(other);
  return Math.hypot(...channels(one).map((value, index) => value - (against[index] ?? 0)));
}

const PLAIN: CellStyle = {
  foreground: null,
  background: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  struck: false,
};

// The engine packs a style into 64 bits: attributes below, then a colour of 25 bits for the text
// and one for the ground. An older form holds the ground as a palette number below that.
const PACKED = 1n << 63n;
const FOREGROUND_AT = 8n;
const BACKGROUND_AT = 33n;
const INDEXED_BACKGROUND_AT = 17n;
const FIELD = (1n << 25n) - 1n;
const DIRECT_COLOR = 1n << 24n;
const INDEXED = (1n << 9n) - 1n;

/** 0 is no colour, then the 16 base colours from 1 and the palette of 256 from 17. */
function colorOf(field: bigint): string | null {
  if ((field & DIRECT_COLOR) !== 0n) {
    return `#${(field & 0xffffffn).toString(16).padStart(6, "0")}`;
  }
  const code = Number(field & INDEXED);
  if (code === 0 || code > 272) return null;
  return cssColor(code <= 16 ? code - 1 : code - 17);
}

function unpack(id: bigint): CellStyle {
  if ((id & PACKED) === 0n) return PLAIN;
  const has = (bit: bigint): boolean => (id & (1n << bit)) !== 0n;
  const ink = (id >> FOREGROUND_AT) & FIELD;
  const ground = (id >> BACKGROUND_AT) & FIELD;
  const older = ground === 0n && (ink & DIRECT_COLOR) === 0n;
  const foreground = colorOf(ink);
  const background = colorOf(older ? (id >> INDEXED_BACKGROUND_AT) & INDEXED : ground);
  const inverse = has(4n);
  return {
    foreground: inverse ? (background ?? "#000000") : foreground,
    background: inverse ? (foreground ?? "#ffffff") : background,
    bold: has(0n),
    dim: has(1n),
    italic: has(2n),
    underline: has(3n),
    struck: has(6n),
  };
}

/** Reads the styles of one frame, each of them once. */
export function styleReader(): (styleId: string) => CellStyle {
  const known = new Map<string, CellStyle>();
  return (styleId) => {
    let style = known.get(styleId);
    if (style === undefined) {
      style = unpack(BigInt(styleId));
      known.set(styleId, style);
    }
    return style;
  };
}
