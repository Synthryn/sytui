import type { StyleInitialValue, StyleSemanticColor } from "./style-registry.ts";

type RichValue = Extract<StyleInitialValue, { readonly kind: "gradient" | "shadow" }>;
type ColorReader = (value: unknown) => StyleSemanticColor;

export function normalizeRichInitialValue(
  kind: "gradient" | "shadow",
  source: Readonly<Record<string, unknown>>,
  colorReader: ColorReader,
): RichValue {
  const envelope = closedRecord(source, ["kind", "value", kind]);
  if (envelope.kind !== kind)
    throw new TypeError("native rich value kind disagreed with its envelope");
  const canonical = Object.hasOwn(envelope, "value");
  const native = Object.hasOwn(envelope, kind);
  if (canonical === native) throw new TypeError("native rich value requires one explicit payload");
  const payload = envelope[canonical ? "value" : kind];
  if (payload === null) return Object.freeze({ kind, value: null });
  if (kind === "gradient") {
    const value = closedRecord(payload, ["stops"]);
    const stops = value.stops;
    if (!Array.isArray(stops) || stops.length < 1 || stops.length > 256)
      throw new TypeError("native gradient stop count was outside 1..256");
    if (Reflect.ownKeys(stops).length !== stops.length + 1)
      throw new TypeError("native gradient requires a dense stop array");
    let previous = 0;
    const normalized: Readonly<{ position: number; color: StyleSemanticColor }>[] = [];
    for (let index = 0; index < stops.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(stops, String(index));
      if (descriptor === undefined || !("value" in descriptor))
        throw new TypeError("native gradient stops require own data values");
      const stop = closedRecord(descriptor.value, ["position", "color"]);
      const position = integer(stop.position, 0, 10_000);
      if (position < previous) throw new TypeError("native gradient stops were descending");
      previous = position;
      normalized.push(Object.freeze({ position, color: paintColor(stop.color, colorReader) }));
    }
    return Object.freeze({ kind, value: Object.freeze({ stops: Object.freeze(normalized) }) });
  }
  const value = closedRecord(payload, ["offset", "blurRadius", "spread", "color"]);
  const offset = closedRecord(value.offset, ["x", "y"]);
  return Object.freeze({
    kind,
    value: Object.freeze({
      offset: Object.freeze({
        x: integer(offset.x, -32_768, 32_768),
        y: integer(offset.y, -32_768, 32_768),
      }),
      blurRadius: integer(value.blurRadius, 0, 32_768),
      spread: integer(value.spread, 0, 32_768),
      color: paintColor(value.color, colorReader),
    }),
  });
}

function paintColor(input: unknown, reader: ColorReader): StyleSemanticColor {
  if (typeof input === "string") return reader(input);
  const source = closedRecord(input, ["kind", "name", "index", "red", "green", "blue", "alpha"]);
  switch (source.kind) {
    case "terminal-default":
      requireFields(source, ["kind"]);
      break;
    case "token":
      requireFields(source, ["kind", "name"]);
      break;
    case "ansi16":
    case "ansi256":
      requireFields(source, ["kind", "index"]);
      break;
    case "rgba":
      requireFields(source, ["kind", "red", "green", "blue", "alpha"]);
      for (const key of ["red", "green", "blue", "alpha"] as const) integer(source[key], 0, 255);
      break;
    default:
      throw new TypeError("native rich color kind was unsupported");
  }
  return reader(source);
}

function closedRecord(
  input: unknown,
  fields: readonly string[],
): Readonly<Record<string, unknown>> {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("native rich value requires an object");
  const prototype: unknown = Object.getPrototypeOf(input);
  if (prototype !== null && prototype !== Object.prototype)
    throw new TypeError("native rich value requires a plain object");
  const output: Record<string, unknown> = { __proto__: null };
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || !fields.includes(key))
      throw new TypeError("native rich value contained an unknown field");
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (descriptor === undefined || !("value" in descriptor))
      throw new TypeError("native rich value requires own data fields");
    output[key] = descriptor.value;
  }
  return output;
}

function integer(value: unknown, minimum: number, maximum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  )
    throw new TypeError("native rich numeric value was out of range");
  return value;
}

function requireFields(source: Readonly<Record<string, unknown>>, fields: readonly string[]): void {
  for (const key in source) {
    if (!fields.includes(key)) throw new TypeError("native rich color contained an unknown field");
  }
}
