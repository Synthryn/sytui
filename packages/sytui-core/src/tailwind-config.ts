import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
} from "@sytui/spec";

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

const CONFIG_KEYS = new Set([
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

const PLUGIN_KEYS = new Set(["id", "name", "handler", "options", "utilities", "variants"]);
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

/**
 * Parse a serialized JSON snapshot without evaluating configuration code.
 * Live objects are rejected before any reflective operation, including Proxy traps.
 */
export function parseTailwindConfig(
  input: unknown,
  options: TailwindConfigParseOptions = {},
): ContractResult<TailwindConfig> {
  try {
    return contractSuccess(normalizeTailwindConfig(input, options));
  } catch (cause: unknown) {
    return tailwindConfigFailure(cause);
  }
}

/** Normalize a serialized JSON snapshot or throw a bounded input error. */
export function normalizeTailwindConfig(
  input: unknown,
  options: TailwindConfigParseOptions = {},
): TailwindConfig {
  const snapshot = decodeSnapshot(input);
  const layers: Readonly<Record<string, unknown>>[] = [];
  collectLayers(snapshot, layers, new Set<object>(), new Set<object>(), 0, {
    edges: 0,
    layers: 0,
    nodes: 0,
  });

  let theme: Readonly<Record<string, TailwindConfigValue>> = freezeRecord({});
  let prefix = "";
  let important: boolean | string = false;
  let content = emptySources();
  let source = emptySources();
  let safelist: readonly TailwindSafelistEntry[] = Object.freeze([]);
  let blocklist: readonly string[] = Object.freeze([]);
  let darkMode: TailwindDarkMode = "media";
  let plugins: readonly TailwindPluginDeclaration[] = Object.freeze([]);
  let utilities: readonly TailwindUtilityDeclaration[] = Object.freeze([]);

  for (const layer of layers) {
    const parsed = parseLayer(layer, options);
    if (parsed.theme !== undefined) {
      theme = mergeTheme(theme, parsed.theme.replace, parsed.theme.extend);
    }
    if (parsed.prefix !== undefined) prefix = parsed.prefix;
    if (parsed.important !== undefined) important = parsed.important;
    if (parsed.content !== undefined) content = mergeSources(content, parsed.content);
    if (parsed.source !== undefined) source = mergeSources(source, parsed.source);
    if (parsed.safelist !== undefined) safelist = mergeEntries(safelist, parsed.safelist);
    if (parsed.blocklist !== undefined) blocklist = mergeStrings(blocklist, parsed.blocklist);
    if (parsed.darkMode !== undefined) darkMode = parsed.darkMode;
    if (parsed.plugins !== undefined) plugins = appendPlugins(plugins, parsed.plugins);
    if (parsed.utilities !== undefined) utilities = mergeUtilities(utilities, parsed.utilities);
  }

  const normalized = freeze({
    blocklist,
    content,
    darkMode,
    important,
    plugins,
    prefix,
    safelist,
    source,
    theme,
    utilities,
  });
  VERIFIED_TAILWIND_CONFIGS.add(normalized);
  return normalized;
}

export function isVerifiedTailwindConfig(value: unknown): value is TailwindConfig {
  return value !== null && typeof value === "object" && VERIFIED_TAILWIND_CONFIGS.has(value);
}

function decodeSnapshot(input: unknown): unknown {
  if (typeof input !== "string") {
    invalid("a serialized JSON Tailwind configuration snapshot", typeof input);
  }
  if (input.length > MAX_SERIALIZED_CONFIG_LENGTH)
    limit("serialized configuration length", input.length);
  try {
    return JSON.parse(input) as unknown;
  } catch {
    invalid("a valid serialized JSON Tailwind configuration snapshot", "invalid JSON");
  }
}

interface ParsedLayer {
  readonly theme:
    | Readonly<{
        readonly replace: Readonly<Record<string, TailwindConfigValue>>;
        readonly extend: Readonly<Record<string, TailwindConfigValue>>;
      }>
    | undefined;
  readonly prefix: string | undefined;
  readonly important: boolean | string | undefined;
  readonly content: TailwindSourcePaths | undefined;
  readonly source: TailwindSourcePaths | undefined;
  readonly safelist: readonly TailwindSafelistEntry[] | undefined;
  readonly blocklist: readonly string[] | undefined;
  readonly darkMode: TailwindDarkMode | undefined;
  readonly plugins: readonly TailwindPluginDeclaration[] | undefined;
  readonly utilities: readonly TailwindUtilityDeclaration[] | undefined;
}

function collectLayers(
  value: unknown,
  layers: Readonly<Record<string, unknown>>[],
  ancestors: Set<object>,
  expanded: Set<object>,
  depth: number,
  budget: PresetBudget,
): void {
  if (depth > MAX_TAILWIND_PRESET_DEPTH) limit("preset nesting depth", depth);
  const config = record(value, "Tailwind configuration");
  if (ancestors.has(config)) invalid("an acyclic Tailwind preset graph", "cycle");
  if (expanded.has(config)) return;
  budget.nodes += 1;
  if (budget.nodes > MAX_TAILWIND_PRESET_NODES) limit("preset node count", budget.nodes);
  expanded.add(config);
  const nextAncestors = new Set(ancestors).add(config);
  const presets = property(config, "presets");
  if (presets !== undefined) {
    const values = array(presets, "Tailwind presets");
    for (const preset of values) {
      budget.edges += 1;
      if (budget.edges > MAX_TAILWIND_PRESET_EDGES) limit("preset edge count", budget.edges);
      collectLayers(preset, layers, nextAncestors, expanded, depth + 1, budget);
    }
  }
  budget.layers += 1;
  if (budget.layers > MAX_TAILWIND_PRESET_LAYERS)
    limit("accumulated preset layer count", budget.layers);
  layers.push(config);
}

interface PresetBudget {
  edges: number;
  layers: number;
  nodes: number;
}

function parseLayer(
  config: Readonly<Record<string, unknown>>,
  options: TailwindConfigParseOptions,
): ParsedLayer {
  for (const key of ownKeys(config)) {
    if (!CONFIG_KEYS.has(key)) invalid("supported Tailwind configuration keys", key);
  }
  const themeValue = property(config, "theme");
  let theme: ParsedLayer["theme"];
  if (themeValue !== undefined) {
    const themeRecord = record(themeValue, "Tailwind theme");
    const extendValue = property(themeRecord, "extend");
    const replace: Record<string, TailwindConfigValue> = {};
    for (const key of ownKeys(themeRecord)) {
      if (key === "extend") continue;
      if (isPrototypeKey(key)) invalid("theme keys without prototype names", key);
      replace[key] = cloneData(property(themeRecord, key), `theme.${key}`, 0);
    }
    const extend =
      extendValue === undefined
        ? freezeRecord({})
        : cloneData(record(extendValue, "Tailwind theme.extend"), "theme.extend", 0);
    if (!isDataRecord(extend)) invalid("a plain object for Tailwind theme.extend", "invalid");
    theme = freeze({ replace: freezeRecord(replace), extend: dataRecord(extend) });
  }

  const prefixValue = property(config, "prefix");
  const importantValue = property(config, "important");
  const contentValue = property(config, "content");
  const sourceValue = property(config, "source");
  const safelistValue = property(config, "safelist");
  const blocklistValue = property(config, "blocklist");
  const darkModeValue = property(config, "darkMode");
  const pluginsValue = property(config, "plugins");
  const utilitiesValue = property(config, "utilities");
  const customUtilitiesValue = property(config, "customUtilities");

  return {
    theme,
    prefix: prefixValue === undefined ? undefined : parsePrefix(prefixValue),
    important: importantValue === undefined ? undefined : parseImportant(importantValue),
    content: contentValue === undefined ? undefined : parseSources(contentValue, "content"),
    source: sourceValue === undefined ? undefined : parseSources(sourceValue, "source"),
    safelist: safelistValue === undefined ? undefined : parseSafelist(safelistValue),
    blocklist:
      blocklistValue === undefined ? undefined : parseStringList(blocklistValue, "blocklist"),
    darkMode: darkModeValue === undefined ? undefined : parseDarkMode(darkModeValue),
    plugins: pluginsValue === undefined ? undefined : parsePlugins(pluginsValue, options),
    utilities: mergeUtilities(
      [],
      [
        ...(utilitiesValue === undefined ? [] : parseUtilities(utilitiesValue, "utilities")),
        ...(customUtilitiesValue === undefined
          ? []
          : parseUtilities(customUtilitiesValue, "customUtilities")),
      ],
    ),
  };
}

function parsePrefix(value: unknown): string {
  const prefix = string(value, "Tailwind prefix");
  if (prefix.length > MAX_PREFIX_LENGTH) {
    invalid(`a Tailwind prefix of at most ${MAX_PREFIX_LENGTH} characters`, prefix);
  }
  text(prefix, "Tailwind prefix");
  if (/[\s:]/u.test(prefix)) invalid("a Tailwind prefix without whitespace or ':'", prefix);
  return prefix;
}

function parseImportant(value: unknown): boolean | string {
  if (typeof value === "boolean") return value;
  const selector = string(value, "Tailwind important selector");
  if (selector.length === 0 || selector.length > MAX_SELECTOR_LENGTH) {
    invalid(
      `a non-empty important selector of at most ${MAX_SELECTOR_LENGTH} characters`,
      selector,
    );
  }
  text(selector, "Tailwind important selector");
  return selector;
}

function parseSources(value: unknown, label: string): TailwindSourcePaths {
  let pathsValue = value;
  let relative = false;
  if (isRecord(value)) {
    const files = property(value, "files");
    if (files === undefined) invalid(`${label} files`, "missing");
    for (const key of ownKeys(value)) {
      if (key !== "files" && key !== "relative") invalid(`${label} files and relative`, key);
    }
    pathsValue = files;
    const relativeValue = property(value, "relative");
    if (relativeValue !== undefined) {
      if (typeof relativeValue !== "boolean")
        invalid(`a boolean ${label}.relative`, typeof relativeValue);
      relative = relativeValue;
    }
  }
  const values =
    typeof pathsValue === "string" ? [pathsValue] : array(pathsValue, `${label} paths`);
  if (values.length > MAX_CONTENT_PATHS) limit(`${label} path count`, values.length);
  const paths = values.map((entry, index) => parsePath(entry, `${label}[${index}]`));
  return freeze({ paths: uniqueStrings(paths), relative });
}

function parsePath(value: unknown, label: string): string {
  const path = string(value, label);
  if (path.length === 0 || path.length > MAX_CONTENT_PATH_LENGTH) {
    invalid(`a non-empty ${label} of at most ${MAX_CONTENT_PATH_LENGTH} characters`, path);
  }
  text(path, label);
  if (path.includes("\u0000")) invalid(`${label} without NUL`, path);
  return path;
}

function parseSafelist(value: unknown): readonly TailwindSafelistEntry[] {
  const values =
    typeof value === "string" || value instanceof RegExp ? [value] : array(value, "safelist");
  if (values.length > MAX_SAFELIST_ENTRIES) limit("safelist entry count", values.length);
  const result = values.map((entry, index) => parseSafelistEntry(entry, `safelist[${index}]`));
  return Object.freeze(result);
}

function parseSafelistEntry(value: unknown, label: string): TailwindSafelistEntry {
  if (typeof value === "string") {
    if (value.length === 0 || value.length > MAX_UTILITY_NAME_LENGTH)
      invalid("a bounded safelist utility", value);
    text(value, label);
    if (/\s/u.test(value)) invalid("a safelist utility without whitespace", value);
    return value;
  }
  if (value instanceof RegExp) return patternEntry(value.source, value.flags, []);
  const source = record(value, label);
  const patternValue = property(source, "pattern");
  if (patternValue === undefined) invalid("a safelist utility or pattern", "missing pattern");
  const pattern =
    patternValue instanceof RegExp ? patternValue.source : string(patternValue, `${label}.pattern`);
  const flagsValue = property(source, "flags");
  const flags =
    flagsValue === undefined
      ? patternValue instanceof RegExp
        ? patternValue.flags
        : ""
      : string(flagsValue, `${label}.flags`);
  const variantsValue = property(source, "variants");
  const variants =
    variantsValue === undefined ? [] : parseNameList(variantsValue, `${label}.variants`);
  for (const key of ownKeys(source)) {
    if (key !== "pattern" && key !== "flags" && key !== "variants")
      invalid("safelist pattern keys", key);
  }
  return patternEntry(pattern, flags, variants);
}

function patternEntry(
  pattern: string,
  flags: string,
  variants: readonly string[],
): TailwindSafelistEntry {
  if (pattern.length === 0 || pattern.length > MAX_UTILITY_NAME_LENGTH)
    invalid("a bounded safelist pattern", pattern);
  text(pattern, "safelist pattern");
  if (!/^[dgimsuvy]*$/u.test(flags) || new Set(flags).size !== flags.length) {
    invalid("valid unique regular-expression flags", flags);
  }
  return freeze({
    flags: flags.split("").toSorted().join(""),
    pattern,
    variants: Object.freeze([...variants]),
  });
}

function parseStringList(value: unknown, label: string): readonly string[] {
  const values = typeof value === "string" ? [value] : array(value, label);
  const max = label === "blocklist" ? MAX_BLOCKLIST_ENTRIES : MAX_SAFELIST_ENTRIES;
  if (values.length > max) limit(`${label} entry count`, values.length);
  return uniqueStrings(values.map((entry, index) => parseUtilityName(entry, `${label}[${index}]`)));
}

function parseDarkMode(value: unknown): TailwindDarkMode {
  if (value === "media" || value === "class" || value === "selector") return value;
  const values = array(value, "darkMode");
  if (values.length !== 2 || (values[0] !== "class" && values[0] !== "selector")) {
    invalid("'media', 'class', 'selector', or [mode, selector] darkMode", "invalid tuple");
  }
  const selector = string(values[1], "darkMode selector");
  if (selector.length === 0 || selector.length > MAX_SELECTOR_LENGTH)
    invalid("a bounded darkMode selector", selector);
  text(selector, "darkMode selector");
  return freeze({ mode: values[0], selector });
}

function parsePlugins(
  value: unknown,
  options: TailwindConfigParseOptions,
): readonly TailwindPluginDeclaration[] {
  const values = array(value, "plugins");
  if (values.length > MAX_PLUGINS) limit("plugin count", values.length);
  return Object.freeze(
    values.map((entry, index) => parsePlugin(entry, `plugins[${index}]`, options)),
  );
}

function parsePlugin(
  value: unknown,
  label: string,
  options: TailwindConfigParseOptions,
): TailwindPluginDeclaration {
  if (typeof value === "string") {
    validatePluginId(value, label);
    return freeze({ id: value, kind: "package", options: null, utilities: [], variants: [] });
  }
  const plugin = record(value, label);
  for (const key of ownKeys(plugin))
    if (!PLUGIN_KEYS.has(key)) invalid("supported plugin keys", key);
  const handler = property(plugin, "handler");
  let kind: TailwindPluginDeclaration["kind"] = "package";
  let idValue = property(plugin, "name") ?? property(plugin, "id");
  if (handler !== undefined) {
    if (isRecord(handler) && property(handler, "registered") !== undefined) {
      for (const key of ownKeys(handler)) {
        if (key !== "registered") invalid("registered plugin handler keys", key);
      }
      const registeredId = string(property(handler, "registered"), `${label}.handler.registered`);
      if (!options.registeredPluginIds?.has(registeredId)) {
        invalid("a host-registered plugin identifier", registeredId);
      }
      idValue = registeredId;
      kind = "registered";
    } else {
      idValue = string(handler, `${label}.handler`);
    }
  }
  const id = string(idValue, `${label}.id`);
  validatePluginId(id, label);
  const optionsValue = property(plugin, "options");
  const utilitiesValue = property(plugin, "utilities");
  const variantsValue = property(plugin, "variants");
  return freeze({
    id,
    kind,
    options: optionsValue === undefined ? null : cloneData(optionsValue, `${label}.options`, 0),
    utilities:
      utilitiesValue === undefined
        ? Object.freeze([])
        : parseUtilities(utilitiesValue, `${label}.utilities`),
    variants:
      variantsValue === undefined
        ? Object.freeze([])
        : parseVariants(variantsValue, `${label}.variants`),
  });
}

function parseUtilities(value: unknown, label: string): readonly TailwindUtilityDeclaration[] {
  const entries: unknown[] = [];
  if (Array.isArray(value)) {
    for (const entry of array(value, label)) entries.push(entry);
  } else {
    const source = record(value, label);
    for (const name of [...ownKeys(source)].toSorted())
      entries.push({ name, declarations: property(source, name) });
  }
  if (entries.length > MAX_UTILITIES) limit(`${label} count`, entries.length);
  return Object.freeze(entries.map((entry, index) => parseUtility(entry, `${label}[${index}]`)));
}

function parseUtility(value: unknown, label: string): TailwindUtilityDeclaration {
  const source = record(value, label);
  for (const key of ownKeys(source)) {
    if (key !== "name" && key !== "declarations" && key !== "variants")
      invalid("utility declaration keys", key);
  }
  const name = parseUtilityName(property(source, "name"), `${label}.name`);
  const declarationsValue = property(source, "declarations");
  const declarations = record(declarationsValue, `${label}.declarations`);
  const normalized: Record<string, string | number> = {};
  const keys = [...ownKeys(declarations)].toSorted();
  if (keys.length === 0) invalid("a non-empty CSS declaration map", label);
  for (const key of keys) {
    if (!/^(?:--[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)$/u.test(key))
      invalid("a CSS property name", key);
    const declaration = property(declarations, key);
    if (
      (typeof declaration !== "string" && typeof declaration !== "number") ||
      (typeof declaration === "number" && !Number.isFinite(declaration))
    ) {
      invalid("a finite string or number CSS declaration value", `${label}.${key}`);
    }
    if (typeof declaration === "string") text(declaration, `${label}.${key}`);
    normalized[key] = declaration;
  }
  const variantsValue = property(source, "variants");
  return freeze({
    declarations: freezeRecord(normalized),
    name,
    variants:
      variantsValue === undefined
        ? Object.freeze([])
        : parseNameList(variantsValue, `${label}.variants`),
  });
}

function parseVariants(value: unknown, label: string): readonly TailwindVariantDeclaration[] {
  const source = record(value, label);
  const variants: TailwindVariantDeclaration[] = [];
  for (const name of [...ownKeys(source)].toSorted()) {
    const selector = string(property(source, name), `${label}.${name}`);
    if (selector.length === 0 || selector.length > MAX_SELECTOR_LENGTH)
      invalid("a bounded variant selector", selector);
    text(selector, `${label}.${name}`);
    variants.push(freeze({ name: parseUtilityName(name, `${label} name`), selector }));
  }
  return Object.freeze(variants);
}

function parseNameList(value: unknown, label: string): readonly string[] {
  const values = typeof value === "string" ? [value] : array(value, label);
  if (values.length > MAX_SAFELIST_ENTRIES) limit(`${label} count`, values.length);
  return Object.freeze(values.map((entry, index) => parseUtilityName(entry, `${label}[${index}]`)));
}

function parseUtilityName(value: unknown, label: string): string {
  const name = string(value, label);
  if (name.length === 0 || name.length > MAX_UTILITY_NAME_LENGTH || /\s/u.test(name)) {
    invalid(`a bounded utility name without whitespace`, name);
  }
  text(name, label);
  return name;
}

function mergeTheme(
  base: Readonly<Record<string, TailwindConfigValue>>,
  replace: Readonly<Record<string, TailwindConfigValue>>,
  extend: Readonly<Record<string, TailwindConfigValue>>,
): Readonly<Record<string, TailwindConfigValue>> {
  let result = { ...base } as Record<string, TailwindConfigValue>;
  for (const key of Object.keys(replace).toSorted()) result[key] = replace[key];
  result = deepMerge(result, extend);
  return dataRecord(result);
}

function deepMerge(
  base: Readonly<Record<string, TailwindConfigValue>>,
  extension: Readonly<Record<string, TailwindConfigValue>>,
): Record<string, TailwindConfigValue> {
  const result = { ...base } as Record<string, TailwindConfigValue>;
  for (const key of Object.keys(extension).toSorted()) {
    const value = extension[key];
    const previous = result[key];
    if (isDataRecord(previous) && isDataRecord(value))
      result[key] = dataRecord(deepMerge(previous, value));
    else result[key] = value;
  }
  return result;
}

function mergeSources(
  base: TailwindSourcePaths,
  incoming: TailwindSourcePaths,
): TailwindSourcePaths {
  return freeze({
    paths: uniqueStrings([...base.paths, ...incoming.paths]),
    relative: incoming.relative || base.relative,
  });
}

function mergeEntries(
  base: readonly TailwindSafelistEntry[],
  incoming: readonly TailwindSafelistEntry[],
): readonly TailwindSafelistEntry[] {
  const result = [...base];
  const keys = new Set(result.map(entryKey));
  for (const entry of incoming) {
    const key = entryKey(entry);
    if (!keys.has(key)) {
      keys.add(key);
      result.push(entry);
    }
  }
  return Object.freeze(result);
}

function mergeStrings(base: readonly string[], incoming: readonly string[]): readonly string[] {
  return uniqueStrings([...base, ...incoming]);
}

function appendPlugins(
  base: readonly TailwindPluginDeclaration[],
  incoming: readonly TailwindPluginDeclaration[],
): readonly TailwindPluginDeclaration[] {
  if (base.length + incoming.length > MAX_PLUGINS)
    limit("plugin count", base.length + incoming.length);
  return Object.freeze([...base, ...incoming]);
}

function mergeUtilities(
  base: readonly TailwindUtilityDeclaration[],
  incoming: readonly TailwindUtilityDeclaration[],
): readonly TailwindUtilityDeclaration[] {
  const result = [...base];
  const positions = new Map(result.map((utility, index) => [utility.name, index]));
  for (const utility of incoming) {
    const position = positions.get(utility.name);
    if (position === undefined) {
      positions.set(utility.name, result.length);
      result.push(utility);
    } else result[position] = utility;
  }
  if (result.length > MAX_UTILITIES) limit("utility count", result.length);
  return Object.freeze(result);
}

function cloneData(value: unknown, label: string, depth: number): TailwindConfigValue {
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
      entries.map((entry, index) => cloneData(entry, `${label}[${index}]`, depth + 1)),
    );
  }
  if (typeof value === "function") invalid("data-only configuration values", `${label}=function`);
  const source = record(value, label);
  const result: Record<string, TailwindConfigValue> = {};
  for (const key of [...ownKeys(source)].toSorted()) {
    if (isPrototypeKey(key)) invalid("configuration data keys without prototype names", key);
    result[key] = cloneData(property(source, key), `${label}.${key}`, depth + 1);
  }
  return dataRecord(result);
}

function validatePluginId(value: string, label: string): void {
  if (value.length === 0 || value.length > MAX_SELECTOR_LENGTH)
    invalid(`a bounded ${label} identifier`, value);
  text(value, label);
}

function text(value: string, label: string): void {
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

function isPrototypeKey(value: string): boolean {
  return value === "__proto__" || value === "constructor" || value === "prototype";
}

function tailwindConfigFailure(cause: unknown): ContractResult<never> {
  const error = cause instanceof TailwindConfigInputError ? cause : undefined;
  return contractFailure({
    code: error?.code ?? "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: error?.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
    operation: "boundary.parse",
    expected: [error?.expected ?? "a bounded Tailwind configuration"],
    received: [error?.received ?? (cause instanceof Error ? `<${cause.name}>` : "<unknown>")],
    remedy: error?.remedy ?? "repair the Tailwind configuration and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

function invalid(expected: string, received: string): never {
  throw new TailwindConfigInputError("SYTUI_BOUNDARY_MALFORMED_VALUE", expected, received);
}

function limit(label: string, received: number): never {
  throw new TailwindConfigInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the Tailwind configuration limit`,
    `${label}=${String(received)}`,
    "reduce the Tailwind configuration and retry",
  );
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string") invalid(`a string for ${label}`, typeof value);
  return value;
}

function array(value: unknown, label: string): readonly unknown[] {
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}

function record(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value))
    invalid(`a plain object for ${label}`, value === null ? "null" : typeof value);
  return value;
}

function property(source: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) invalid(`a data property for ${key}`, "accessor");
  return descriptor.value;
}

function ownKeys(source: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = Reflect.ownKeys(source);
  if (keys.length > MAX_OBJECT_KEYS) limit("configuration key count", keys.length);
  const stringKeys: string[] = [];
  for (const key of keys) {
    if (typeof key === "symbol") invalid("string-only configuration keys", "symbol");
    stringKeys.push(key);
  }
  return stringKeys;
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(values)]);
}

function entryKey(entry: TailwindSafelistEntry): string {
  return typeof entry === "string"
    ? `literal:${entry}`
    : `pattern:${entry.pattern}/${entry.flags}/${entry.variants.join(",")}`;
}

function emptySources(): TailwindSourcePaths {
  return freeze({ paths: Object.freeze([]), relative: false });
}

function isDataRecord(value: unknown): value is Readonly<Record<string, TailwindConfigValue>> {
  return isRecord(value);
}

function dataRecord(
  value: Readonly<Record<string, TailwindConfigValue>>,
): Readonly<Record<string, TailwindConfigValue>> {
  return freezeRecord(value);
}

function freezeRecord<Value>(
  value: Readonly<Record<string, Value>>,
): Readonly<Record<string, Value>> {
  return Object.freeze({ ...value });
}

function freeze<Value extends object>(value: Value): Readonly<Value> {
  return Object.freeze(value);
}
