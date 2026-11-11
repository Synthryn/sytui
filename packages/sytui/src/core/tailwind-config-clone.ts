import {
  MAX_CONFIG_DEPTH,
  MAX_OBJECT_KEYS,
  array,
  dataRecord,
  invalid,
  isPrototypeKey,
  limit,
  ownKeys,
  property,
  record,
  text,
  type TailwindConfigValue,
} from "./tailwind-config-private.ts";

/** Clone JSON-like configuration data while enforcing depth, size, and key bounds. */
export function cloneTailwindConfigData(
  value: unknown,
  label: string,
  depth: number,
): TailwindConfigValue {
  if (depth > MAX_CONFIG_DEPTH) limit("configuration nesting depth", depth);
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (
      !Number.isFinite(value) ||
      (!Number.isSafeInteger(value) && Math.abs(value) > Number.MAX_SAFE_INTEGER)
    )
      invalid("a finite configuration number", label);
    return value;
  }
  if (typeof value === "string") {
    text(value, label);
    return value;
  }
  if (Array.isArray(value)) {
    const entries = array(value, label);
    if (entries.length > MAX_OBJECT_KEYS) limit(`${label} item count`, entries.length);
    return Object.freeze(
      entries.map((entry, index) =>
        cloneTailwindConfigData(entry, `${label}[${index}]`, depth + 1),
      ),
    );
  }
  if (typeof value === "function") invalid("data-only configuration values", `${label}=function`);
  const source = record(value, label);
  const result: Record<string, TailwindConfigValue> = {};
  for (const key of [...ownKeys(source)].toSorted()) {
    if (isPrototypeKey(key)) invalid("configuration data keys without prototype names", key);
    result[key] = cloneTailwindConfigData(property(source, key), `${label}.${key}`, depth + 1);
  }
  return dataRecord(result);
}
