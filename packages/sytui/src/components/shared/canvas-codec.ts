import { MAX_MEDIA_PAYLOAD_BYTES } from "./media-contract.ts";

/**
 * Writer for the engine's `canvas.paths` version 1 payload; the byte layout is documented in
 * `crates/sytui-engine-paint/src/paint/canvas_path.rs` and pinned by a shared hex vector in
 * `test/components/canvas-codec.test.ts` and `crates/sytui-engine/tests/canvas_icon_contract.rs`.
 */

export type CanvasColorObject = Readonly<{
  red: number;
  green: number;
  blue: number;
  /** 0-255; omitted is opaque. */
  alpha?: number;
}>;
/**
 * `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(r, g, b)`, `rgba(r, g, b, a)`
 * (`a` is 0-1) or a channel object. Named, ANSI and theme colors are not
 * accepted: canvas payloads carry resolved RGBA only.
 */
export type CanvasColor = string | CanvasColorObject;
export type CanvasCommand =
  | readonly ["M" | "L", number, number]
  | readonly ["Q", number, number, number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"];
export interface CanvasShape {
  /** Commands, or SVG path data limited to absolute `M L Q C Z` (logical pixels). */
  readonly path: string | readonly CanvasCommand[];
  readonly fill?: CanvasColor;
  readonly fillRule?: "nonzero" | "evenodd";
  readonly stroke?: CanvasColor;
  /** Logical pixels, default 1. */
  readonly strokeWidth?: number;
  readonly cap?: "butt" | "round" | "square";
  readonly join?: "miter" | "round" | "bevel";
  /** Dimensionless ratio, default 4. */
  readonly miterLimit?: number;
}

const MAX_CANVAS_SHAPES = 256;
export const MAX_CANVAS_COMMANDS = 4096;
/** Payload cap: one binary media property carries at most the media property limit. */
export const MAX_CANVAS_PAYLOAD_BYTES = MAX_MEDIA_PAYLOAD_BYTES;
const MAX_TICKS = 16_777_216;
const TICKS = 256;
const ARITY = { M: 2, L: 2, Q: 4, C: 6, Z: 0 } as const;
const CAPS = { butt: 0, round: 1, square: 2 } as const;
const JOINS = { miter: 0, round: 1, bevel: 2 } as const;
const TOKEN = /[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/gu;

type CommandLetter = keyof typeof ARITY;

function isCommandLetter(value: string): value is CommandLetter {
  return Object.hasOwn(ARITY, value);
}

function command(letter: CommandLetter, n: readonly number[]): CanvasCommand {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = n;
  if (letter === "Z") return ["Z"];
  if (letter === "Q") return [letter, a, b, c, d];
  if (letter === "C") return [letter, a, b, c, d, e, f];
  return [letter, a, b];
}

/** Parse the supported SVG subset: absolute `M L Q C Z` with implicit repetition. */
export function parseCanvasPath(data: string): readonly CanvasCommand[] {
  if (typeof data !== "string") throw new TypeError("canvas path data must be a string");
  if (data.replace(TOKEN, "").replaceAll(/[\s,]/gu, "") !== "") {
    throw new TypeError("canvas path data contains unsupported syntax");
  }
  const commands: CanvasCommand[] = [];
  let letter: CommandLetter | undefined;
  let numbers: number[] = [];
  const flush = (): void => {
    if (letter === undefined) return;
    const arity = ARITY[letter];
    if (arity === 0 ? numbers.length !== 0 : numbers.length === 0 || numbers.length % arity !== 0) {
      throw new TypeError(`canvas path command ${letter} has the wrong number of coordinates`);
    }
    if (arity === 0) commands.push(command(letter, []));
    else {
      for (let offset = 0; offset < numbers.length; offset += arity) {
        // Extra pairs after M are implicit LineTo, as in SVG.
        const tag = letter === "M" && offset > 0 ? "L" : letter;
        commands.push(command(tag, numbers.slice(offset, offset + arity)));
      }
    }
    numbers = [];
  };
  for (const token of data.match(TOKEN) ?? []) {
    if (/^[A-Za-z]$/u.test(token)) {
      flush();
      if (!isCommandLetter(token)) {
        throw new TypeError(`canvas path command ${token} is unsupported; use absolute M L Q C Z`);
      }
      letter = token;
    } else if (letter === undefined) {
      throw new TypeError("canvas path data must start with a command");
    } else {
      numbers.push(Number(token));
    }
  }
  flush();
  return commands;
}

function tick(value: number, label: string): number {
  const fixed = Math.round(value * TICKS);
  if (!Number.isFinite(value) || Math.abs(fixed) > MAX_TICKS) {
    throw new RangeError(`canvas ${label} must be finite and within ±65536 logical pixels`);
  }
  return fixed;
}

function channel(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError("canvas color channels must be integers from 0 to 255");
  }
  return value;
}

export function parseCanvasColor(color: CanvasColor): readonly [number, number, number, number] {
  if (typeof color !== "string") {
    return [
      channel(color.red),
      channel(color.green),
      channel(color.blue),
      channel(color.alpha ?? 255),
    ];
  }
  const text = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/u.exec(text)?.[1];
  if (hex !== undefined) {
    const full = hex.length <= 4 ? hex.replaceAll(/./gu, (digit) => digit + digit) : hex;
    const [red = 0, green = 0, blue = 0, alpha = 255] = (full.match(/../gu) ?? []).map((pair) =>
      Number.parseInt(pair, 16),
    );
    return [red, green, blue, alpha];
  }
  const functional = /^rgba?\(([^)]*)\)$/u
    .exec(text)?.[1]
    ?.split(",")
    .map((part) => part.trim());
  if (
    functional !== undefined &&
    (functional.length === 3 || functional.length === 4) &&
    functional.every((part) => /^\d*\.?\d+$/u.test(part))
  ) {
    const [red = 0, green = 0, blue = 0] = functional.slice(0, 3).map(Number);
    const ratio = functional.length === 4 ? Number(functional[3]) : 1;
    if (ratio > 1) throw new RangeError("canvas rgba() alpha must be from 0 to 1");
    return [channel(red), channel(green), channel(blue), Math.round(ratio * 255)];
  }
  throw new TypeError(`canvas color ${JSON.stringify(color)} is not a supported form`);
}

class Writer {
  readonly bytes: number[] = [];
  byte(value: number): void {
    this.bytes.push(value);
  }
  u16(value: number): void {
    this.bytes.push(value & 0xff, value >>> 8);
  }
  i32(value: number): void {
    const view = new DataView(new ArrayBuffer(4));
    view.setInt32(0, value, true);
    for (let index = 0; index < 4; index += 1) this.bytes.push(view.getUint8(index));
  }
  color(color: readonly number[]): void {
    this.bytes.push(...color);
  }
}

function writeShape(out: Writer, shape: CanvasShape): void {
  const commands = typeof shape.path === "string" ? parseCanvasPath(shape.path) : shape.path;
  if (commands.length > MAX_CANVAS_COMMANDS)
    throw new RangeError(
      `canvas shape has ${commands.length.toString()} commands; the limit is ${MAX_CANVAS_COMMANDS.toString()}`,
    );
  if (commands[0]?.[0] !== "M") throw new TypeError("canvas shape paths must start with M");
  out.byte(Number(shape.fill !== undefined) | (Number(shape.stroke !== undefined) << 1));
  if (shape.fill !== undefined) {
    out.color(parseCanvasColor(shape.fill));
    out.byte(shape.fillRule === "evenodd" ? 1 : 0);
  }
  if (shape.stroke !== undefined) {
    const width = tick(shape.strokeWidth ?? 1, "stroke width");
    const miter = tick(shape.miterLimit ?? 4, "miter limit");
    if (width < 0 || miter < TICKS)
      throw new RangeError("canvas stroke width or miter limit is invalid");
    out.color(parseCanvasColor(shape.stroke));
    out.i32(width);
    out.byte(CAPS[shape.cap ?? "butt"]);
    out.byte(JOINS[shape.join ?? "miter"]);
    out.i32(miter);
  }
  out.u16(commands.length);
  for (const item of commands) {
    const [letter, ...coordinates] = item;
    if (!isCommandLetter(letter) || coordinates.length !== ARITY[letter]) {
      throw new TypeError(`canvas command ${letter} is malformed`);
    }
    out.byte("MLQCZ".indexOf(letter));
    for (const value of coordinates) out.i32(tick(value, "coordinate"));
  }
  if (out.bytes.length > MAX_CANVAS_PAYLOAD_BYTES) {
    throw new RangeError(`canvas payload exceeds ${MAX_CANVAS_PAYLOAD_BYTES.toString()} bytes`);
  }
}

/** Encode shapes as a `canvas.paths` v1 payload. */
export function encodeCanvasShapes(shapes: readonly CanvasShape[]): Uint8Array {
  if (shapes.length > MAX_CANVAS_SHAPES) {
    throw new RangeError(
      `canvas has ${shapes.length.toString()} shapes; the limit is ${MAX_CANVAS_SHAPES.toString()}`,
    );
  }
  const out = new Writer();
  out.byte(1);
  out.u16(shapes.length);
  for (const shape of shapes) writeShape(out, shape);
  return Uint8Array.from(out.bytes);
}
