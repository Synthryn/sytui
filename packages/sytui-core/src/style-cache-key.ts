import { invalid } from "./style-validation.ts";
import type { StyleTheme } from "./style.ts";

export function styleCacheKey(value: unknown): string {
  return serializeStyleCacheValue(value, new WeakSet<object>());
}

// Serialized keys of themes whose whole object graph is frozen.  Frozen graphs
// are immutable, so the memo can never go stale; any theme with a mutable part
// is re-serialized on every compile.
const frozenThemeKeys = new WeakMap<object, string>();

export function themeCacheKey(theme: StyleTheme): string {
  const known = frozenThemeKeys.get(theme);
  if (known !== undefined) return known;
  const key = styleCacheKey(theme);
  if (isDeeplyFrozen(theme, new Set<object>())) frozenThemeKeys.set(theme, key);
  return key;
}

function isDeeplyFrozen(value: unknown, visited: Set<object>): boolean {
  if (typeof value !== "object" || value === null) return true;
  if (visited.has(value)) return true;
  // Typed-array elements cannot be frozen, so a view is never immutable.
  if (!Object.isFrozen(value) || ArrayBuffer.isView(value)) return false;
  visited.add(value);
  // An accessor can return a different value on every read, so it is never immutable.
  return Object.keys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return (
      descriptor !== undefined &&
      descriptor.get === undefined &&
      descriptor.set === undefined &&
      isDeeplyFrozen(descriptor.value, visited)
    );
  });
}

function serializeStyleCacheValue(value: unknown, ancestors: WeakSet<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  switch (typeof value) {
    case "string":
      return `string:${JSON.stringify(value)}`;
    case "boolean":
      return value ? "boolean:true" : "boolean:false";
    case "number":
      if (Number.isNaN(value)) return "number:NaN";
      if (Object.is(value, -0)) return "number:-0";
      if (value === Number.POSITIVE_INFINITY) return "number:+Infinity";
      if (value === Number.NEGATIVE_INFINITY) return "number:-Infinity";
      return `number:${String(value)}`;
    case "bigint":
      return `bigint:${String(value)}`;
    case "object":
      break;
    case "undefined":
      return "undefined";
    case "function":
    case "symbol":
      invalid("a serializable style input", typeof value);
  }
  if (ancestors.has(value)) invalid("an acyclic style input", "cycle");
  if (
    Reflect.get(value, "kind") === "stylesheet" &&
    typeof Reflect.get(value, "source") === "string"
  ) {
    return `stylesheet:${JSON.stringify(Reflect.get(value, "source"))}`;
  }
  ancestors.add(value);
  let result: string;
  if (Array.isArray(value)) {
    result = `array:${value.length}[${Array.from({ length: value.length }, (_, index) =>
      Object.hasOwn(value, index) ? serializeStyleCacheValue(value[index], ancestors) : "<hole>",
    ).join(",")}]`;
  } else if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    result = `view:${value.constructor.name}:${Array.from(bytes).join(",")}`;
  } else {
    const prototype = Reflect.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      invalid("a plain serializable style input", Object.prototype.toString.call(value));
    }
    const entries = Object.keys(value).toSorted();
    result = `object:{${entries
      .map(
        (key) =>
          `${JSON.stringify(key)}:${serializeStyleCacheValue(Reflect.get(value, key), ancestors)}`,
      )
      .join(",")}}`;
  }
  ancestors.delete(value);
  return result;
}
