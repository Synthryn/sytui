import { STYLE_AUTHORING_LIMITS as limits } from "../../../src/jsx/generated/style-authoring.ts";

export class StyleAuthoringEncodeError extends Error {
  readonly code:
    | "style_authoring.limit"
    | "style_authoring.value"
    | "style_authoring.text"
    | "style_authoring.root_field";
  constructor(code: StyleAuthoringEncodeError["code"]) {
    super(code);
    this.name = "StyleAuthoringEncodeError";
    this.code = code;
  }
}

export type StyleSourceValue =
  | Readonly<{ kind: "boolean"; value: boolean; size: number }>
  | Readonly<{ kind: "number"; value: number; size: number }>
  | Readonly<{ kind: "text"; value: string; bytes: number; size: number }>
  | Readonly<{ kind: "list"; items: readonly StyleSourceValue[]; size: number }>
  | StyleSourceRecord;
interface StyleSourceEntry {
  readonly key: string;
  readonly bytes: number;
  readonly value: StyleSourceValue;
}
export interface StyleSourceRecord {
  readonly kind: "record";
  readonly keys: readonly string[];
  readonly entries: readonly StyleSourceEntry[];
  readonly size: number;
}

export function snapshotStyleSource(input: unknown): StyleSourceValue {
  return new Snapshot().value(input, 0);
}

class Snapshot {
  #bytes = 41;
  #values = 0;
  readonly #ancestors = new Set<object>();

  #charge(bytes: number): void {
    this.#bytes += bytes;
    if (this.#bytes > limits.packetBytes)
      throw new StyleAuthoringEncodeError("style_authoring.limit");
  }

  value(input: unknown, depth: number): StyleSourceValue {
    this.#values += 1;
    if (this.#values > limits.values) throw new StyleAuthoringEncodeError("style_authoring.limit");
    if (typeof input === "boolean") {
      this.#charge(1);
      return { kind: "boolean", value: input, size: 1 };
    }
    if (typeof input === "number") {
      if (!Number.isFinite(input)) throw new StyleAuthoringEncodeError("style_authoring.value");
      this.#charge(9);
      return { kind: "number", value: Object.is(input, -0) ? 0 : input, size: 9 };
    }
    if (typeof input === "string") {
      const bytes = textBytes(input);
      this.#charge(5 + bytes);
      return { kind: "text", value: input, bytes, size: 5 + bytes };
    }
    if (input === null || typeof input !== "object")
      throw new StyleAuthoringEncodeError("style_authoring.value");
    if (depth >= limits.nesting) throw new StyleAuthoringEncodeError("style_authoring.limit");
    if (this.#ancestors.has(input)) throw new StyleAuthoringEncodeError("style_authoring.value");
    const list = Array.isArray(input);
    const keys = Reflect.ownKeys(input);
    if (keys.length > limits.entries + (list ? 1 : 0))
      throw new StyleAuthoringEncodeError("style_authoring.limit");
    if (!textKeys(keys)) throw new StyleAuthoringEncodeError("style_authoring.value");
    this.#ancestors.add(input);
    this.#charge(9);
    try {
      return list ? this.#list(input, keys, depth + 1) : this.#record(input, keys, depth + 1);
    } finally {
      this.#ancestors.delete(input);
    }
  }

  #list(input: object, keys: readonly string[], depth: number): StyleSourceValue {
    const length: unknown = Object.getOwnPropertyDescriptor(input, "length")?.value;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0)
      throw new StyleAuthoringEncodeError("style_authoring.value");
    if (length > limits.entries) throw new StyleAuthoringEncodeError("style_authoring.limit");
    if (keys.length !== length + 1) throw new StyleAuthoringEncodeError("style_authoring.value");
    const items: StyleSourceValue[] = [];
    let size = 9;
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
      if (descriptor === undefined || !("value" in descriptor))
        throw new StyleAuthoringEncodeError("style_authoring.value");
      const item = this.value(descriptor.value, depth);
      items.push(item);
      size += item.size;
    }
    return { kind: "list", items, size };
  }

  #record(input: object, sourceKeys: readonly string[], depth: number): StyleSourceRecord {
    const prototype: unknown = Object.getPrototypeOf(input);
    if (prototype !== null && prototype !== Object.prototype)
      throw new StyleAuthoringEncodeError("style_authoring.value");
    const keys = sourceKeys;
    const entries: StyleSourceEntry[] = [];
    let size = 9;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (descriptor === undefined || !("value" in descriptor))
        throw new StyleAuthoringEncodeError("style_authoring.value");
      const value: unknown = descriptor.value;
      const bytes = textBytes(key);
      this.#charge(4 + bytes);
      if (value === undefined) {
        this.#values += 1;
        if (this.#values > limits.values)
          throw new StyleAuthoringEncodeError("style_authoring.limit");
        continue;
      }
      const item = this.value(value, depth);
      entries.push({ key, bytes, value: item });
      size += 4 + bytes + item.size;
    }
    const ordered = entries.toSorted((left, right) =>
      left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
    );
    return { kind: "record", keys, entries: ordered, size };
  }
}

function textKeys(keys: readonly (string | symbol)[]): keys is readonly string[] {
  return keys.every((key) => typeof key === "string");
}

function textBytes(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(index + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff))
        throw new StyleAuthoringEncodeError("style_authoring.text");
      index += 1;
      bytes += 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new StyleAuthoringEncodeError("style_authoring.text");
    } else {
      bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    }
    if (bytes > limits.textBytes) throw new StyleAuthoringEncodeError("style_authoring.limit");
  }
  return bytes;
}
