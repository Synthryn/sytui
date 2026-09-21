import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
} from "@sytui/spec";

import { cloneTailwindConfigData } from "./tailwind-config-clone.ts";
import {
  appendPlugins,
  mergeEntries,
  mergeSources,
  mergeStrings,
  mergeTheme,
  mergeUtilities,
} from "./tailwind-config-merge.ts";
import {
  collectTailwindConfigLayers,
  parseTailwindNameList,
  parseTailwindPlugins,
  parseTailwindUtilities,
  parseUtilityName,
} from "./tailwind-config-presets.ts";
import {
  CONFIG_KEYS,
  MAX_BLOCKLIST_ENTRIES,
  MAX_CONTENT_PATH_LENGTH,
  MAX_CONTENT_PATHS,
  MAX_PREFIX_LENGTH,
  MAX_SAFELIST_ENTRIES,
  MAX_SELECTOR_LENGTH,
  MAX_SERIALIZED_CONFIG_LENGTH,
  MAX_UTILITY_NAME_LENGTH,
  TailwindConfigInputError,
  array,
  dataRecord,
  emptySources,
  freeze,
  freezeRecord,
  invalid,
  isDataRecord,
  isRecord,
  isVerifiedTailwindConfigValue,
  limit,
  markVerifiedTailwindConfig,
  ownKeys,
  property,
  record,
  string,
  text,
  type TailwindConfig,
  type TailwindConfigParseOptions,
  type TailwindConfigValue,
  type TailwindDarkMode,
  type TailwindSafelistEntry,
  type TailwindSourcePaths,
  uniqueStrings,
} from "./tailwind-config-private.ts";

export {
  MAX_TAILWIND_PRESET_DEPTH,
  MAX_TAILWIND_PRESET_EDGES,
  MAX_TAILWIND_PRESET_LAYERS,
  MAX_TAILWIND_PRESET_NODES,
  TailwindConfigInputError,
} from "./tailwind-config-private.ts";
export type {
  TailwindConfig,
  TailwindConfigFailureCode,
  TailwindConfigParseOptions,
  TailwindConfigValue,
  TailwindDarkMode,
  TailwindPluginDeclaration,
  TailwindSafelistEntry,
  TailwindSourcePaths,
  TailwindUtilityDeclaration,
  TailwindVariantDeclaration,
} from "./tailwind-config-private.ts";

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
  collectTailwindConfigLayers(snapshot, layers, new Set<object>(), new Set<object>(), 0, {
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
  let plugins: readonly TailwindConfig["plugins"][number][] = Object.freeze([]);
  let utilities: readonly TailwindConfig["utilities"][number][] = Object.freeze([]);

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
  markVerifiedTailwindConfig(normalized);
  return normalized;
}

export function isVerifiedTailwindConfig(value: unknown): value is TailwindConfig {
  return isVerifiedTailwindConfigValue(value);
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
  readonly plugins: readonly TailwindConfig["plugins"][number][] | undefined;
  readonly utilities: readonly TailwindConfig["utilities"][number][] | undefined;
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
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        invalid("theme keys without prototype names", key);
      }
      replace[key] = cloneTailwindConfigData(property(themeRecord, key), `theme.${key}`, 0);
    }
    const extend =
      extendValue === undefined
        ? freezeRecord({})
        : cloneTailwindConfigData(record(extendValue, "Tailwind theme.extend"), "theme.extend", 0);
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
    plugins: pluginsValue === undefined ? undefined : parseTailwindPlugins(pluginsValue, options),
    utilities: mergeUtilities(
      [],
      [
        ...(utilitiesValue === undefined
          ? []
          : parseTailwindUtilities(utilitiesValue, "utilities")),
        ...(customUtilitiesValue === undefined
          ? []
          : parseTailwindUtilities(customUtilitiesValue, "customUtilities")),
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
    variantsValue === undefined ? [] : parseTailwindNameList(variantsValue, `${label}.variants`);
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
