import type { StyleRegistryRegistrationInput } from "./style-registry.ts";

type Target = "registry" | "extension" | "both";
interface Limits {
  readonly registry: number;
  readonly extension: number;
  readonly properties: number;
  readonly ranges: number;
  readonly utilities: number;
  readonly variants: number;
  readonly nesting: number;
}
interface Defaults {
  readonly namespace: string;
  readonly revision: string;
  readonly extensionRevision: string;
}
const typedArrayByteLengthDescriptor = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength",
);

export function snapshotRegistration(
  input: StyleRegistryRegistrationInput,
  defaults: Defaults,
  limits: Limits,
): StyleRegistryRegistrationInput {
  plainRecord(input);
  const snapshot = new RegistrationSnapshot(limits);
  const output: Record<string, unknown> = { __proto__: null };
  for (const key of ["namespace", "revision", "extensionRevision"] as const) {
    const value = ownValue(input, key) ?? defaults[key];
    if (typeof value !== "string") throw new TypeError("style registry text field was malformed");
    output[key] = snapshot.value(value, key === "extensionRevision" ? "extension" : "both", 0);
  }
  for (const [key, alias, maximum, target] of [
    ["properties", "entries", limits.properties, "registry"],
    ["extensionRanges", "ranges", limits.ranges, "registry"],
    ["utilities", "utilities", limits.utilities, "extension"],
    ["variants", "variants", limits.variants, "extension"],
  ] as const) {
    const value = ownValue(input, key) ?? (alias === key ? undefined : ownValue(input, alias));
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) throw new TypeError(`style registry ${key} must be an array`);
    output[key] = snapshot.value(value, target, 0, maximum);
  }
  for (const key of ["property", "utility", "variant"] as const) {
    const value = ownValue(input, key);
    if (value !== undefined && value !== null)
      output[key] = snapshot.value(value, key === "property" ? "registry" : "extension", 0);
  }
  // Only transport structure is copied. Native admission still owns the schema.
  return Object.freeze(output);
}

class RegistrationSnapshot {
  readonly #limits: Limits;
  readonly #ancestors = new Set<object>();
  #registry = 0;
  #extension = 0;
  constructor(limits: Limits) {
    this.#limits = limits;
  }

  #charge(amount: number, target: Target): void {
    if (target !== "extension") {
      if (amount > this.#limits.registry - this.#registry)
        throw new RangeError("style registry declaration exceeds its byte budget");
      this.#registry += amount;
    }
    if (target !== "registry") {
      if (amount > this.#limits.extension - this.#extension)
        throw new RangeError("style extension declaration exceeds its byte budget");
      this.#extension += amount;
    }
  }

  #textBytes(value: string, target: Target): number {
    const registry = this.#limits.registry - this.#registry;
    const extension = this.#limits.extension - this.#extension;
    const maximum =
      target === "registry"
        ? registry
        : target === "extension"
          ? extension
          : Math.min(registry, extension);
    return utf8Bytes(value, maximum);
  }

  value(input: unknown, target: Target, depth: number, maximum?: number): unknown {
    if (
      input === undefined ||
      input === null ||
      typeof input === "boolean" ||
      typeof input === "number"
    )
      return input;
    if (typeof input === "string") {
      this.#charge(this.#textBytes(input, target) + 4, target);
      return input;
    }
    if (typeof input !== "object")
      throw new TypeError("style registry declaration contains an unsupported value");
    if (depth > this.#limits.nesting)
      throw new RangeError("style registry declaration nesting exceeds its limit");
    if (this.#ancestors.has(input))
      throw new TypeError("style registry declaration contains a cycle");
    if (ArrayBuffer.isView(input) && input instanceof Uint8Array) {
      if (typedArrayByteLengthDescriptor?.get === undefined)
        throw new TypeError("typed byte inspection is unavailable");
      const length: unknown = typedArrayByteLengthDescriptor.get.call(input);
      if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0)
        throw new TypeError("style registry byte value was malformed");
      this.#charge(length + 4, target);
      const bytes: number[] = [];
      for (let index = 0; index < length; index += 1) {
        const byte = input[index];
        if (byte === undefined)
          throw new TypeError("style registry byte value changed during capture");
        bytes.push(byte);
      }
      return Object.freeze(bytes);
    }
    this.#ancestors.add(input);
    try {
      if (Array.isArray(input)) {
        const length = ownValue(input, "length");
        if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0)
          throw new TypeError("style registry array length was malformed");
        if (maximum !== undefined && length > maximum)
          throw new RangeError("style registry collection exceeds its limit");
        this.#charge(16 + length, target);
        const keys = Reflect.ownKeys(input);
        if (keys.length !== length + 1)
          throw new TypeError("style registry arrays must be dense data arrays");
        const result: unknown[] = [];
        for (let index = 0; index < length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
          if (descriptor === undefined || !("value" in descriptor))
            throw new TypeError("style registry arrays must contain own data values");
          result.push(this.value(descriptor.value, target, depth + 1));
        }
        return Object.freeze(result);
      }
      plainRecord(input);
      this.#charge(32, target);
      const result: Record<string, unknown> = { __proto__: null };
      for (const key of Reflect.ownKeys(input)) {
        if (typeof key !== "string")
          throw new TypeError("style registry records cannot contain symbol fields");
        this.#charge(this.#textBytes(key, target) + 4, target);
        result[key] = this.value(ownValue(input, key), target, depth + 1);
      }
      return Object.freeze(result);
    } finally {
      this.#ancestors.delete(input);
    }
  }
}

function plainRecord(value: unknown): asserts value is object {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("style registry record must be a plain object");
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype)
    throw new TypeError("style registry record must be a plain object");
}

function ownValue(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor))
    throw new TypeError("style registry records must contain own data values");
  return descriptor.value;
}

function utf8Bytes(value: string, maximum: number): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(index + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff))
        throw new TypeError("style registry text must be valid UTF-16");
      index += 1;
      bytes += 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError("style registry text must be valid UTF-16");
    } else bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    if (bytes > maximum) throw new RangeError("style registry declaration exceeds its byte budget");
  }
  return bytes;
}
