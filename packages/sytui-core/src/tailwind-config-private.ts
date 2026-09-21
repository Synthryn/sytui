const MAX_CONFIG_DEPTH = 32;
const MAX_OBJECT_KEYS = 512;
const MAX_DATA_STRING_LENGTH = 8_192;
const MAX_CONTENT_PATHS = 256;
const MAX_CONTENT_PATH_LENGTH = 1_024;
const MAX_SAFELIST_ENTRIES = 512;
const MAX_BLOCKLIST_ENTRIES = 512;
const MAX_PLUGINS = 128;
const MAX_UTILITIES = 1_024;
const MAX_UTILITY_NAME_LENGTH = 256;
const MAX_SELECTOR_LENGTH = 512;
const MAX_PREFIX_LENGTH = 64;
const MAX_SERIALIZED_CONFIG_LENGTH = 1_048_576;
export const MAX_TAILWIND_PRESET_DEPTH = 32;
export const MAX_TAILWIND_PRESET_NODES = 1_024;
export const MAX_TAILWIND_PRESET_EDGES = 2_048;
export const MAX_TAILWIND_PRESET_LAYERS = 1_024;

const VERIFIED_TAILWIND_CONFIGS = new WeakSet<object>();

/** JSON-like values accepted in themes, preset options, and plugin options. */
export type TailwindConfigValue =
  | null
  | boolean
  | number
  | string
  | readonly TailwindConfigValue[]
  | Readonly<{ readonly [key: string]: TailwindConfigValue }>;

export interface TailwindSourcePaths {
  readonly paths: readonly string[];
  readonly relative: boolean;
}

export type TailwindDarkMode =
  | "media"
  | "class"
  | "selector"
  | Readonly<{
      readonly mode: "class" | "selector";
      readonly selector: string;
    }>;

export interface TailwindUtilityDeclaration {
  readonly name: string;
  readonly declarations: Readonly<Record<string, string | number>>;
  readonly variants: readonly string[];
}

export interface TailwindVariantDeclaration {
  readonly name: string;
  readonly selector: string;
}

export interface TailwindPluginDeclaration {
  readonly id: string;
  readonly kind: "package" | "registered";
  readonly options: TailwindConfigValue;
  readonly utilities: readonly TailwindUtilityDeclaration[];
  readonly variants: readonly TailwindVariantDeclaration[];
}

export type TailwindSafelistEntry =
  | string
  | Readonly<{
      readonly pattern: string;
      readonly flags: string;
      readonly variants: readonly string[];
    }>;

export interface TailwindConfig {
  readonly theme: Readonly<Record<string, TailwindConfigValue>>;
  readonly prefix: string;
  readonly important: boolean | string;
  readonly content: TailwindSourcePaths;
  readonly source: TailwindSourcePaths;
  readonly safelist: readonly TailwindSafelistEntry[];
  readonly blocklist: readonly string[];
  readonly darkMode: TailwindDarkMode;
  readonly plugins: readonly TailwindPluginDeclaration[];
  readonly utilities: readonly TailwindUtilityDeclaration[];
}

/** Host-owned plugin IDs accepted by the serialized registered-plugin declaration. */
export interface TailwindConfigParseOptions {
  readonly registeredPluginIds?: ReadonlySet<string>;
}

export type TailwindConfigFailureCode =
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE";

export class TailwindConfigInputError extends Error {
  readonly code: TailwindConfigFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: TailwindConfigFailureCode,
    expected: string,
    received: string,
    remedy = "repair the Tailwind configuration and retry",
  ) {
    super(`${code}: ${received}`);
    this.name = "TailwindConfigInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export const CONFIG_KEYS = new Set([
  "theme",
  "presets",
  "prefix",
  "important",
  "content",
  "source",
  "safelist",
  "blocklist",
  "darkMode",
  "plugins",
  "utilities",
  "customUtilities",
]);

export const PLUGIN_KEYS = new Set(["id", "name", "handler", "options", "utilities", "variants"]);

export { MAX_BLOCKLIST_ENTRIES, MAX_CONFIG_DEPTH, MAX_CONTENT_PATH_LENGTH, MAX_CONTENT_PATHS };
export {
  MAX_DATA_STRING_LENGTH,
  MAX_UTILITY_NAME_LENGTH,
  MAX_OBJECT_KEYS,
  MAX_PLUGINS,
  MAX_PREFIX_LENGTH,
  MAX_SELECTOR_LENGTH,
  MAX_SERIALIZED_CONFIG_LENGTH,
  MAX_SAFELIST_ENTRIES,
  MAX_UTILITIES,
};

export function markVerifiedTailwindConfig(value: TailwindConfig): void {
  VERIFIED_TAILWIND_CONFIGS.add(value);
}

export function isVerifiedTailwindConfigValue(value: unknown): value is TailwindConfig {
  return value !== null && typeof value === "object" && VERIFIED_TAILWIND_CONFIGS.has(value);
}

export function text(value: string, label: string): void {
  if (value.length > MAX_DATA_STRING_LENGTH || hasControlCharacter(value)) {
    invalid(`a bounded ${label} string`, value);
  }
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code < 0x20 || code === 0x7f)) return true;
  }
  return false;
}

export function isPrototypeKey(value: string): boolean {
  return value === "__proto__" || value === "constructor" || value === "prototype";
}

export function invalid(expected: string, received: string): never {
  throw new TailwindConfigInputError("SYTUI_BOUNDARY_MALFORMED_VALUE", expected, received);
}

export function limit(label: string, received: number): never {
  throw new TailwindConfigInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the Tailwind configuration limit`,
    `${label}=${String(received)}`,
    "reduce the Tailwind configuration and retry",
  );
}

export function string(value: unknown, label: string): string {
  if (typeof value !== "string") invalid(`a string for ${label}`, typeof value);
  return value;
}

export function array(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) invalid(`an array for ${label}`, typeof value);
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (lengthDescriptor === undefined || !("value" in lengthDescriptor)) {
    invalid(`a data length for ${label}`, "accessor");
  }
  if (!Number.isSafeInteger(lengthDescriptor.value) || lengthDescriptor.value < 0) {
    invalid(`a bounded length for ${label}`, String(lengthDescriptor.value));
  }
  const entries: unknown[] = [];
  for (let index = 0; index < lengthDescriptor.value; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor)) {
      invalid(`dense data entries for ${label}`, `missing or accessor entry ${index}`);
    }
    entries.push(descriptor.value);
  }
  return entries;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}

export function record(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value))
    invalid(`a plain object for ${label}`, value === null ? "null" : typeof value);
  return value;
}

export function property(source: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) invalid(`a data property for ${key}`, "accessor");
  return descriptor.value;
}

export function ownKeys(source: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = Reflect.ownKeys(source);
  if (keys.length > MAX_OBJECT_KEYS) limit("configuration key count", keys.length);
  const stringKeys: string[] = [];
  for (const key of keys) {
    if (typeof key === "symbol") invalid("string-only configuration keys", "symbol");
    stringKeys.push(key);
  }
  return stringKeys;
}

export function uniqueStrings(values: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(values)]);
}

export function entryKey(entry: TailwindSafelistEntry): string {
  return typeof entry === "string"
    ? `literal:${entry}`
    : `pattern:${entry.pattern}/${entry.flags}/${entry.variants.join(",")}`;
}

export function emptySources(): TailwindSourcePaths {
  return freeze({ paths: Object.freeze([]), relative: false });
}

export function isDataRecord(
  value: unknown,
): value is Readonly<Record<string, TailwindConfigValue>> {
  return isRecord(value);
}

export function dataRecord(
  value: Readonly<Record<string, TailwindConfigValue>>,
): Readonly<Record<string, TailwindConfigValue>> {
  return freezeRecord(value);
}

export function freezeRecord<Value>(
  value: Readonly<Record<string, Value>>,
): Readonly<Record<string, Value>> {
  return Object.freeze({ ...value });
}

export function freeze<Value extends object>(value: Value): Readonly<Value> {
  return Object.freeze(value);
}
