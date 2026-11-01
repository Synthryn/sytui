import { SliceMutationError } from "./mutation-slice-error.ts";

export type SlicePaintColor =
  | Readonly<{ kind: "default" }>
  | Readonly<{ kind: "ansi16" | "ansi256"; index: number }>
  | Readonly<{ kind: "rgba"; red: number; green: number; blue: number; alpha: number }>;
export interface SliceGradientStop {
  readonly position: number;
  readonly color: SlicePaintColor;
}
export interface SliceGradient {
  readonly stops: readonly SliceGradientStop[];
}
export interface SliceShadow {
  readonly offset: Readonly<{ x: number; y: number }>;
  readonly blurRadius: number;
  readonly spread: number;
  readonly color: SlicePaintColor;
}

function invalid(detail: string): never {
  throw new SliceMutationError("invalid-value", detail);
}

function data(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") invalid("paint value must be a record");
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    invalid("paint fields must be own data properties");
  }
  return descriptor.value as unknown;
}

function shape(value: unknown, keys: readonly string[]): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid("paint value must be a record");
  }
  const actual = Reflect.ownKeys(value);
  if (
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    invalid("paint value has unknown or missing fields");
  }
}

function integer(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    invalid("paint number is outside its integer bounds");
  }
  return value;
}

function color(value: unknown): SlicePaintColor {
  const kind = data(value, "kind");
  switch (kind) {
    case "default":
      shape(value, ["kind"]);
      return Object.freeze({ kind });
    case "ansi16":
    case "ansi256":
      shape(value, ["kind", "index"]);
      return Object.freeze({
        kind,
        index: integer(data(value, "index"), 0, kind === "ansi16" ? 15 : 255),
      });
    case "rgba":
      shape(value, ["kind", "red", "green", "blue", "alpha"]);
      return Object.freeze({
        kind,
        red: integer(data(value, "red"), 0, 255),
        green: integer(data(value, "green"), 0, 255),
        blue: integer(data(value, "blue"), 0, 255),
        alpha: integer(data(value, "alpha"), 0, 255),
      });
    default:
      return invalid("paint color kind is unknown");
  }
}

export function snapshotGradient(value: unknown): SliceGradient | null {
  if (value === null) return null;
  shape(value, ["stops"]);
  const source = data(value, "stops");
  if (!Array.isArray(source)) invalid("gradient stops must be an array");
  const count = integer(data(source, "length"), 1, 256);
  if (Reflect.ownKeys(source).length !== count + 1)
    invalid("gradient stops must be a dense data array");
  const stops: SliceGradientStop[] = [];
  let previous = 0;
  for (let index = 0; index < count; index += 1) {
    const stop = data(source, String(index));
    shape(stop, ["position", "color"]);
    const position = integer(data(stop, "position"), previous, 10_000);
    stops.push(Object.freeze({ position, color: color(data(stop, "color")) }));
    previous = position;
  }
  return Object.freeze({ stops: Object.freeze(stops) });
}

export function snapshotShadow(value: unknown): SliceShadow | null {
  if (value === null) return null;
  shape(value, ["offset", "blurRadius", "spread", "color"]);
  const offset = data(value, "offset");
  shape(offset, ["x", "y"]);
  return Object.freeze({
    offset: Object.freeze({
      x: integer(data(offset, "x"), -32_768, 32_768),
      y: integer(data(offset, "y"), -32_768, 32_768),
    }),
    blurRadius: integer(data(value, "blurRadius"), 0, 32_768),
    spread: integer(data(value, "spread"), 0, 32_768),
    color: color(data(value, "color")),
  });
}

function colorSize(value: SlicePaintColor): number {
  return value.kind === "default" ? 1 : value.kind === "rgba" ? 5 : 2;
}

function writeColor(bytes: Uint8Array, offset: number, value: SlicePaintColor): number {
  switch (value.kind) {
    case "default":
      bytes[offset] = 0;
      return offset + 1;
    case "ansi16":
      bytes.set([1, value.index], offset);
      return offset + 2;
    case "ansi256":
      bytes.set([2, value.index], offset);
      return offset + 2;
    case "rgba":
      bytes.set([3, value.red, value.green, value.blue, value.alpha], offset);
      return offset + 5;
  }
}

export function encodeGradient(input: unknown): Uint8Array {
  const value = snapshotGradient(input);
  if (value === null) return Uint8Array.of(4, 0);
  const size = 4 + value.stops.reduce((total, stop) => total + 2 + colorSize(stop.color), 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set([4, 1]);
  view.setUint16(2, value.stops.length, true);
  let offset = 4;
  for (const stop of value.stops) {
    view.setUint16(offset, stop.position, true);
    offset = writeColor(bytes, offset + 2, stop.color);
  }
  return bytes;
}

export function encodeShadow(input: unknown): Uint8Array {
  const value = snapshotShadow(input);
  if (value === null) return Uint8Array.of(5, 0);
  const bytes = new Uint8Array(18 + colorSize(value.color));
  const view = new DataView(bytes.buffer);
  bytes.set([5, 1]);
  view.setInt32(2, value.offset.x, true);
  view.setInt32(6, value.offset.y, true);
  view.setUint32(10, value.blurRadius, true);
  view.setUint32(14, value.spread, true);
  writeColor(bytes, 18, value.color);
  return bytes;
}

export function readPaintValue(
  view: DataView,
  start: number,
  kind: 4 | 5,
): {
  readonly value:
    | Readonly<{ kind: "gradient"; value: SliceGradient | null }>
    | Readonly<{ kind: "shadow"; value: SliceShadow | null }>;
  readonly offset: number;
} {
  let offset = start + 1;
  const requireBytes = (count: number): void => {
    if (offset < 0 || offset > view.byteLength - count)
      throw new SliceMutationError("truncated", "paint value is truncated");
  };
  const byte = (): number => {
    requireBytes(1);
    return view.getUint8(offset++);
  };
  const word = (): number => {
    requireBytes(2);
    const value = view.getUint16(offset, true);
    offset += 2;
    return value;
  };
  const scalar = (signed: boolean): number => {
    requireBytes(4);
    const value = signed ? view.getInt32(offset, true) : view.getUint32(offset, true);
    offset += 4;
    return value;
  };
  const readColor = (): SlicePaintColor => {
    switch (byte()) {
      case 0:
        return { kind: "default" };
      case 1:
        return { kind: "ansi16", index: integer(byte(), 0, 15) };
      case 2:
        return { kind: "ansi256", index: byte() };
      case 3:
        return { kind: "rgba", red: byte(), green: byte(), blue: byte(), alpha: byte() };
      default:
        return invalid("paint color tag is unknown");
    }
  };
  const present = byte();
  if (present !== 0 && present !== 1) invalid("paint presence tag is unknown");
  if (kind === 4) {
    let value: SliceGradient | null = null;
    if (present === 1) {
      const count = integer(word(), 1, 256);
      const stops: SliceGradientStop[] = [];
      let previous = 0;
      for (let index = 0; index < count; index += 1) {
        const position = integer(word(), previous, 10_000);
        stops.push({ position, color: readColor() });
        previous = position;
      }
      value = { stops };
    }
    return { value: { kind: "gradient", value }, offset };
  }
  const value: SliceShadow | null =
    present === 0
      ? null
      : {
          offset: {
            x: integer(scalar(true), -32_768, 32_768),
            y: integer(scalar(true), -32_768, 32_768),
          },
          blurRadius: integer(scalar(false), 0, 32_768),
          spread: integer(scalar(false), 0, 32_768),
          color: readColor(),
        };
  return { value: { kind: "shadow", value }, offset };
}

function sameColor(first: SlicePaintColor, second: SlicePaintColor): boolean {
  if (first.kind !== second.kind) return false;
  switch (first.kind) {
    case "default":
      return true;
    case "ansi16":
    case "ansi256":
      return second.kind === first.kind && first.index === second.index;
    case "rgba":
      return (
        second.kind === "rgba" &&
        first.red === second.red &&
        first.green === second.green &&
        first.blue === second.blue &&
        first.alpha === second.alpha
      );
  }
}

export function sameGradient(first: SliceGradient | null, second: SliceGradient | null): boolean {
  if (first === null || second === null) return first === second;
  if (first.stops.length !== second.stops.length) return false;
  return first.stops.every((stop, index) => {
    const other = second.stops[index];
    return (
      other !== undefined && stop.position === other.position && sameColor(stop.color, other.color)
    );
  });
}

export function sameShadow(first: SliceShadow | null, second: SliceShadow | null): boolean {
  if (first === null || second === null) return first === second;
  return (
    first.offset.x === second.offset.x &&
    first.offset.y === second.offset.y &&
    first.blurRadius === second.blurRadius &&
    first.spread === second.spread &&
    sameColor(first.color, second.color)
  );
}
