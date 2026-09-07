import {
  contractSuccess,
  parseCssDeclarations,
  parseCssValue,
  parseCssDeclarationsWithValues,
  tokenizeCss,
  type ContractResult,
  type CssDeclaration,
  type CssToken,
  type CssTypedDeclaration,
} from "@sytui/spec";

import { type ResolvedStyleDeclaration, type StyleCascadeDeclaration } from "./style-cascade.ts";
import { StyleInputError, styleFailure } from "./style-validation.ts";
import type { StyleVariantContext, StyleVariantEvaluation } from "./style-variants.ts";
import type { StyleUtilityRegistration } from "./style-registry.ts";
import type { TailwindConfig, TailwindPluginDeclaration } from "./tailwind-config.ts";

const MAX_THEME_VARIABLES = 1_024;
const MAX_THEME_UTILITIES = 256;
const MAX_THEME_UTILITY_DECLARATIONS = 64;
const MAX_THEME_PLUGINS = 128;
const MAX_THEME_VARIANTS = 128;
const MAX_THEME_VALUE_LENGTH = 8_192;
const MAX_THEME_UTILITY_NAME = 256;
const MAX_THEME_SOURCE_BYTES = 65_536;
const MAX_THEME_TOKENS = 16_384;
const MAX_THEME_ROOT_FONT_SIZE = 4_096;
const THEME_VARIABLE = /^--([A-Za-z0-9][A-Za-z0-9_-]*?)(?:-(.*))?$/u;
const UTILITY_NAME = /^(?:[A-Za-z0-9@_.\u002f-])+(?:-\*)?$/u;
const PLUGIN_ID = /^(?:[A-Za-z0-9@_.\u002f-]){1,256}$/u;
const freeze = Object.freeze;

export type TailwindThemeMode = "default" | "inline" | "reference" | "static";

export interface TailwindThemeVariable {
  readonly name: string;
  readonly namespace: string;
  readonly key: string;
  readonly value: string;
  readonly mode: TailwindThemeMode;
  readonly sourceOrder: number;
}

export interface TailwindThemeVariant {
  readonly name: string;
  readonly selector: string;
  readonly sourceOrder: number;
}

export interface TailwindCustomUtility {
  readonly name: string;
  readonly pattern: string;
  readonly functional: boolean;
  readonly declarations: readonly CssDeclaration[];
  readonly variants: readonly string[];
  readonly sourceOrder: number;
}

export interface TailwindTheme {
  readonly variables: readonly TailwindThemeVariable[];
  readonly values: Readonly<Record<string, string>>;
  readonly namespaces: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly breakpoints: Readonly<Record<string, number>>;
  readonly declarations: readonly StyleCascadeDeclaration[];
  readonly utilities: readonly TailwindCustomUtility[];
  readonly variants: readonly TailwindThemeVariant[];
  readonly plugins: readonly TailwindPluginDeclaration[];
  readonly namespace: (name: string) => Readonly<Record<string, string>>;
  readonly resolve: (namespace: string, key?: string | null) => string | null;
}

export interface TailwindThemeParseOptions {
  readonly rootFontSize?: number;
  readonly registeredPluginIds?: ReadonlySet<string>;
  readonly maxBytes?: number;
}

export interface TailwindUtilityCompileOptions {
  readonly context?: StyleVariantContext;
  readonly order?: number;
}

export interface TailwindUtilityCompilation {
  readonly token: string;
  readonly utility: string;
  readonly declarations: readonly ResolvedStyleDeclaration[];
  readonly evaluations: readonly StyleVariantEvaluation[];
  readonly status: "active" | "inactive";
}

export interface TailwindUtilityRegistry {
  readonly utilities: readonly TailwindCustomUtility[];
  readonly registrations: readonly StyleUtilityRegistration[];
  readonly resolve: (token: string) => TailwindCustomUtility | undefined;
}

export function parseTailwindTheme(
  source: string,
  options: TailwindThemeParseOptions = {},
): ContractResult<TailwindTheme> {
  try {
    return contractSuccess(normalizeTailwindTheme(source, options));
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

export const parseTailwindThemeCss = parseTailwindTheme;
export const parseTailwindStylesheet = parseTailwindTheme;

export function normalizeTailwindTheme(
  source: string,
  options: TailwindThemeParseOptions = {},
): TailwindTheme {
  if (typeof source !== "string") invalid("a serialized Tailwind CSS stylesheet", typeof source);
  const maxBytes = options.maxBytes ?? MAX_THEME_SOURCE_BYTES;
  const tokensResult = tokenizeThemeSource(source, maxBytes);
  if (!tokensResult.ok) invalid("valid Tailwind CSS syntax", tokensResult.error.code);
  const blocks = scanBlocks(tokensResult.value);
  const variables = new Map<string, TailwindThemeVariable>();
  const declarations: StyleCascadeDeclaration[] = [];
  const utilities: TailwindCustomUtility[] = [];
  const variants: TailwindThemeVariant[] = [];
  const plugins: TailwindPluginDeclaration[] = [];
  let sourceOrder = 0;

  for (const block of blocks) {
    if (block.kind === "theme") {
      sourceOrder = applyThemeBlock(block, variables, declarations, sourceOrder);
      continue;
    }
    if (block.kind === "utility") {
      const parsed = parseUtilityDeclarations(block.body, block.name);
      if (parsed.length === 0) invalid("a non-empty @utility declaration block", block.name);
      if (utilities.length >= MAX_THEME_UTILITIES)
        limit("custom utility count", utilities.length + 1);
      if (parsed.length > MAX_THEME_UTILITY_DECLARATIONS) {
        limit("custom utility declaration count", parsed.length);
      }
      utilities.push(
        freeze({
          declarations: freeze(parsed),
          functional: block.name.endsWith("-*") || block.name.includes("*"),
          name: block.name.endsWith("-*") ? block.name.slice(0, -2) : block.name,
          pattern: block.name,
          sourceOrder,
          variants: freeze([]),
        }),
      );
      sourceOrder += 1;
      continue;
    }
    if (block.kind === "variant") {
      if (variants.length >= MAX_THEME_VARIANTS) limit("custom variant count", variants.length + 1);
      variants.push(freeze({ name: block.name, selector: block.selector, sourceOrder }));
      sourceOrder += 1;
      continue;
    }
    if (block.kind === "plugin") {
      if (plugins.length >= MAX_THEME_PLUGINS) limit("plugin count", plugins.length + 1);
      if (!options.registeredPluginIds?.has(block.id)) {
        invalid("a host-registered plugin identifier", block.id);
      }
      plugins.push(
        freeze({
          id: block.id,
          kind: "registered",
          options: null,
          utilities: freeze([]),
          variants: freeze([]),
        }),
      );
      sourceOrder += 1;
    }
  }

  return buildTheme(variables, declarations, utilities, variants, plugins, options.rootFontSize);
}

function applyThemeBlock(
  block: Extract<ScannedBlock, { readonly kind: "theme" }>,
  variables: Map<string, TailwindThemeVariable>,
  declarations: StyleCascadeDeclaration[],
  sourceOrder: number,
): number {
  for (const declaration of parseThemeDeclarations(block.body, "@theme")) {
    if (!declaration.property.startsWith("--")) {
      invalid("custom property declarations inside @theme", declaration.property);
    }
    const value = declaration.value.trim();
    if (value.length === 0 || value.length > MAX_THEME_VALUE_LENGTH) {
      invalid("a bounded @theme variable value", value);
    }
    const split = themeVariable(declaration.property);
    if (split.key === "*") {
      if (value !== "initial") invalid("initial for a @theme namespace reset", value);
      for (const name of variables.keys()) {
        if (name === split.namespace || name.startsWith(`${split.namespace}-`))
          variables.delete(name);
      }
      sourceOrder += 1;
      continue;
    }
    if (value === "initial") {
      variables.delete(declaration.property);
      sourceOrder += 1;
      continue;
    }
    if (!variables.has(declaration.property) && variables.size >= MAX_THEME_VARIABLES) {
      limit("theme variable count", variables.size + 1);
    }
    variables.set(
      declaration.property,
      freeze({
        key: split.key,
        mode: block.mode,
        name: declaration.property,
        namespace: split.namespace,
        sourceOrder,
        value,
      }),
    );
    declarations.push(
      freeze({ ...declaration, layer: "theme", order: sourceOrder, origin: "theme" }),
    );
    sourceOrder += 1;
  }
  return sourceOrder;
}
export function createTailwindThemeFromConfig(config: TailwindConfig): TailwindTheme {
  if (config === null || typeof config !== "object")
    invalid("a normalized Tailwind config", typeof config);
  const variables = new Map<string, TailwindThemeVariable>();
  flattenConfigTheme(config.theme, variables, 0);
  const utilities = [
    ...config.utilities,
    ...config.plugins.flatMap((plugin) => plugin.utilities),
  ].map((utility, index) => {
    const declarations = Object.entries(utility.declarations).map((entry) =>
      parseRawDeclaration(entry[0], String(entry[1])),
    );
    const pattern = utility.name;
    return freeze({
      declarations: freeze(declarations),
      functional: pattern.endsWith("-*"),
      name: pattern.endsWith("-*") ? pattern.slice(0, -2) : pattern,
      pattern,
      sourceOrder: index,
      variants: freeze([...utility.variants]),
    });
  });
  const variants = config.plugins.flatMap((plugin) =>
    plugin.variants.map((variant, index) =>
      freeze({ name: variant.name, selector: variant.selector, sourceOrder: index }),
    ),
  );
  return buildTheme(variables, [], utilities, variants, config.plugins, undefined);
}
export const tailwindThemeFromConfig = createTailwindThemeFromConfig;
export {
  compileTailwindUtilities,
  compileTailwindUtility,
  compileTailwindUtilityOrThrow,
  createTailwindUtilityRegistry,
  createTailwindUtilityRegistryExtension,
  resolveTailwindUtilities,
} from "./tailwind-utility.ts";
interface ScannedBlockBase {
  readonly body: string;
}
type ScannedBlock =
  | (ScannedBlockBase & { readonly kind: "theme"; readonly mode: TailwindThemeMode })
  | (ScannedBlockBase & { readonly kind: "utility"; readonly name: string })
  | (ScannedBlockBase & {
      readonly kind: "variant";
      readonly name: string;
      readonly selector: string;
    })
  | (ScannedBlockBase & { readonly kind: "plugin"; readonly id: string });
function tokenizeThemeSource(source: string, maxBytes: number): ReturnType<typeof tokenizeCss> {
  if (maxBytes < 1 || maxBytes > MAX_THEME_SOURCE_BYTES) limit("theme source bytes", maxBytes);
  return tokenizeCss(source, { maxBytes, maxTokens: MAX_THEME_TOKENS });
}
function scanBlocks(tokens: readonly CssToken[]): readonly ScannedBlock[] {
  const blocks: ScannedBlock[] = [];
  let index = 0;
  while (index < tokens.length) {
    while (isTrivia(tokens[index])) index += 1;
    const token = tokens[index];
    if (token === undefined || token.kind === "eof") break;
    if (token.kind === "at-keyword") {
      const name = token.value.slice(1).toLowerCase();
      const header: CssToken[] = [];
      index += 1;
      let delimiter: "block" | "statement" | null = null;
      for (; index < tokens.length; index += 1) {
        const current = tokens[index];
        if (isTrivia(current)) continue;
        if (current.kind === "open-brace") {
          delimiter = "block";
          break;
        }
        if (current.kind === "semicolon") {
          delimiter = "statement";
          break;
        }
        header.push(current);
      }
      if (name === "plugin") {
        if (delimiter !== "statement") invalid("a semicolon-terminated @plugin id", name);
        const id = tokensText(header).replace(/^['"]|['"]$/gu, "");
        validatePlugin(id);
        blocks.push({ body: "", id, kind: "plugin" });
        index += 1;
        continue;
      }
      if (name === "custom-variant") {
        if (delimiter !== "statement") invalid("a semicolon-terminated @custom-variant", name);
        const parsed = parseCustomVariantHeader(header);
        blocks.push({ body: "", kind: "variant", name: parsed.name, selector: parsed.selector });
        index += 1;
        continue;
      }
      if (name !== "theme" && name !== "utility") {
        if (delimiter === "block") index = blockEnd(tokens, index) + 1;
        else if (delimiter === "statement") index += 1;
        else invalid("a supported Tailwind at-rule", `@${name}`);
        continue;
      }
      if (delimiter !== "block") invalid(`a block @${name} rule`, `@${name}`);
      const end = blockEnd(tokens, index);
      const body = tokensText(tokens.slice(index + 1, end));
      if (name === "theme") {
        blocks.push({ body, kind: "theme", mode: parseThemeMode(header) });
      } else {
        const utility = tokensText(header);
        validateUtilityPattern(utility);
        blocks.push({ body, kind: "utility", name: utility });
      }
      index = end + 1;
      continue;
    }
    index += 1;
    while (index < tokens.length && !isTrivia(tokens[index])) {
      if (tokens[index]?.kind === "open-brace") {
        index = blockEnd(tokens, index) + 1;
        break;
      }
      if (tokens[index]?.kind === "semicolon") {
        index += 1;
        break;
      }
      index += 1;
    }
  }
  return freeze(blocks);
}

function parseThemeDeclarations(source: string, label: string): readonly CssTypedDeclaration[] {
  const result = parseCssDeclarationsWithValues(
    normalizeThemeWildcardProperties(stripNestedThemeRules(source)),
    {
      maxBytes: MAX_THEME_SOURCE_BYTES,
      maxTokens: MAX_THEME_TOKENS,
    },
  );
  if (!result.ok) invalid(`valid CSS declarations for ${label}`, result.error.code);
  return result.value.map((declaration) => {
    if (!declaration.property.endsWith("-__sytui_wildcard")) return declaration;
    const property = declaration.property.replace(/-__sytui_wildcard$/u, "-*");
    return { ...declaration, property, rawProperty: property };
  });
}

function normalizeThemeWildcardProperties(source: string): string {
  return source.replace(/(^|[;{]\s*)(--[A-Za-z0-9_-]+)-\*/gu, "$1$2-__sytui_wildcard");
}

function stripNestedThemeRules(source: string): string {
  const tokensResult = tokenizeCss(source, {
    maxBytes: MAX_THEME_SOURCE_BYTES,
    maxTokens: MAX_THEME_TOKENS,
  });
  if (!tokensResult.ok) invalid("valid nested @theme rules", tokensResult.error.code);
  const tokens = tokensResult.value;
  const retained: string[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.kind !== "at-keyword") {
      retained.push(token.raw);
      index += 1;
      continue;
    }
    index += 1;
    while (index < tokens.length && isTrivia(tokens[index])) index += 1;
    while (index < tokens.length) {
      const current = tokens[index];
      if (current.kind === "open-brace") {
        index = blockEnd(tokens, index) + 1;
        break;
      }
      if (current.kind === "semicolon") {
        index += 1;
        break;
      }
      index += 1;
    }
  }
  return retained.join("");
}

function parseUtilityDeclarations(source: string, label: string): readonly CssDeclaration[] {
  const result = parseCssDeclarations(source, {
    maxBytes: MAX_THEME_SOURCE_BYTES,
    maxTokens: MAX_THEME_TOKENS,
  });
  if (!result.ok) invalid(`valid CSS declarations for ${label}`, result.error.code);
  return result.value;
}

function parseThemeMode(header: readonly CssToken[]): TailwindThemeMode {
  const values = header.map(tokenText).filter(Boolean);
  if (values.length === 0) return "default";
  for (const value of values) {
    if (value !== "default" && value !== "inline" && value !== "reference" && value !== "static") {
      invalid("supported @theme modifiers", value);
    }
  }
  const mode = values[0];
  if (mode === "default" || mode === "inline" || mode === "reference" || mode === "static")
    return mode;
  invalid("supported @theme modifiers", mode ?? "missing");
}

function parseCustomVariantHeader(header: readonly CssToken[]): {
  readonly name: string;
  readonly selector: string;
} {
  const values = header.map(tokenText).filter(Boolean);
  const name = values[0];
  if (name === undefined || !/^[A-Za-z0-9_.-]{1,128}$/u.test(name))
    invalid("a custom variant name", name ?? "missing");
  const selector = values
    .slice(1)
    .join("")
    .replace(/^\(|\)$/gu, "");
  if (selector.length === 0 || selector.length > MAX_THEME_VALUE_LENGTH)
    invalid("a custom variant selector", selector);
  return { name, selector };
}

function blockEnd(tokens: readonly CssToken[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind === "open-brace") depth += 1;
    else if (token?.kind === "close-brace") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  invalid("a closed Tailwind at-rule block", "unclosed block");
}

function buildTheme(
  variables: ReadonlyMap<string, TailwindThemeVariable>,
  declarations: readonly StyleCascadeDeclaration[],
  utilities: readonly TailwindCustomUtility[],
  variants: readonly TailwindThemeVariant[],
  plugins: readonly TailwindPluginDeclaration[],
  rootFontSize = 16,
): TailwindTheme {
  if (
    !Number.isFinite(rootFontSize) ||
    rootFontSize <= 0 ||
    rootFontSize > MAX_THEME_ROOT_FONT_SIZE
  ) {
    invalid("a positive bounded root font size", String(rootFontSize));
  }
  const values: Record<string, string> = {};
  const namespaces: Record<string, Record<string, string>> = {};
  for (const variable of variables.values()) {
    values[variable.name] = variable.value;
    (namespaces[variable.namespace] ??= {})[variable.key] = variable.value;
  }
  const frozenNamespaces = Object.fromEntries(
    Object.entries(namespaces).map(([name, entries]) => [name, freeze({ ...entries })]),
  ) as Record<string, Readonly<Record<string, string>>>;
  const breakpoints: Record<string, number> = {};
  for (const [name, value] of Object.entries(frozenNamespaces["--breakpoint"] ?? {})) {
    breakpoints[name] = breakpointPixels(value, rootFontSize);
  }
  const frozenValues = freeze({ ...values });
  const frozenBreakpoints = freeze({ ...breakpoints });
  const frozenVariables = freeze(
    [...variables.values()].toSorted((left, right) => left.sourceOrder - right.sourceOrder),
  );
  const frozenPlugins = freeze([...plugins]);
  const frozenUtilities = freeze([...utilities]);
  const frozenVariants = freeze([...variants]);
  const resolve = (namespace: string, key: string | null = null): string | null => {
    const normalized = namespace.startsWith("--") ? namespace : `--${namespace}`;
    if (key === null || key === "") return frozenValues[normalized] ?? null;
    return frozenNamespaces[normalized]?.[key] ?? frozenValues[`${normalized}-${key}`] ?? null;
  };
  return freeze({
    breakpoints: frozenBreakpoints,
    declarations: freeze([...declarations]),
    namespace: (name: string) =>
      frozenNamespaces[name.startsWith("--") ? name : `--${name}`] ?? freeze({}),
    namespaces: freeze(frozenNamespaces),
    plugins: frozenPlugins,
    resolve,
    utilities: frozenUtilities,
    values: frozenValues,
    variables: frozenVariables,
    variants: frozenVariants,
  });
}

function themeVariable(name: string): { readonly namespace: string; readonly key: string } {
  if (!THEME_VARIABLE.test(name)) invalid("a valid Tailwind theme variable", name);
  const match = THEME_VARIABLE.exec(name);
  if (match === null) invalid("a valid Tailwind theme variable", name);
  const prefix = match[1];
  const key = match[2] ?? "";
  return { key, namespace: `--${prefix}` };
}
function breakpointPixels(value: string, rootFontSize: number): number {
  const parsed = parseCssValue(value);
  if (!parsed.ok) invalid("a CSS breakpoint length", value);
  if (parsed.value.kind === "number") return parsed.value.value;
  if (parsed.value.kind !== "length") invalid("a px, rem, em, or numeric breakpoint", value);
  if (parsed.value.unit === "px") return parsed.value.value;
  if (parsed.value.unit === "rem" || parsed.value.unit === "em")
    return parsed.value.value * rootFontSize;
  invalid("a px, rem, em, or numeric breakpoint", value);
}
function flattenConfigTheme(
  value: Readonly<Record<string, unknown>>,
  variables: Map<string, TailwindThemeVariable>,
  order: number,
  path: readonly string[] = [],
): number {
  for (const [key, entry] of Object.entries(value)) {
    const next = [...path, key];
    if (isRecord(entry)) {
      order = flattenConfigTheme(entry, variables, order, next);
      continue;
    }
    if (typeof entry !== "string" && typeof entry !== "number")
      invalid("scalar Tailwind theme values", key);
    const [namespacePart, ...rest] = next;
    const namespace = namespacePart?.startsWith("--")
      ? namespacePart
      : `--${CONFIG_NAMESPACE_ALIASES[namespacePart ?? ""] ?? namespacePart}`;
    const variableName = rest.length === 0 ? namespace : `${namespace}-${rest.join("-")}`;
    variables.set(
      variableName,
      freeze({
        key: rest.join("-"),
        mode: "default",
        name: variableName,
        namespace,
        sourceOrder: order,
        value: String(entry),
      }),
    );
    order += 1;
  }
  return order;
}
const CONFIG_NAMESPACE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  colors: "color",
  fontFamily: "font",
  fontSize: "text",
  screens: "breakpoint",
  spacing: "spacing",
});
function parseRawDeclaration(property: string, value: string): CssDeclaration {
  if (!/^(?:--[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)$/u.test(property))
    invalid("a CSS property name", property);
  const result = parseCssDeclarations(`${property}: ${value};`);
  if (!result.ok || result.value.length !== 1) invalid("a valid CSS utility declaration", value);
  return result.value[0];
}
function validateUtilityPattern(value: string): void {
  if (value.length === 0 || value.length > MAX_THEME_UTILITY_NAME || !UTILITY_NAME.test(value)) {
    invalid("a bounded custom utility pattern", value);
  }
  if (value.includes("*") && !value.endsWith("-*"))
    invalid("a trailing custom utility wildcard", value);
}
function validatePlugin(value: string): void {
  if (!PLUGIN_ID.test(value)) invalid("a safe registered plugin identifier", value);
}
function tokenText(token: CssToken): string {
  if (token.kind === "whitespace" || token.kind === "comment" || token.kind === "eof") return "";
  if ("value" in token && typeof token.value === "string") return token.value;
  return token.raw;
}
function tokensText(tokens: readonly CssToken[]): string {
  return tokens.map(tokenText).join("");
}

function isTrivia(token: CssToken | undefined): boolean {
  return token?.kind === "whitespace" || token?.kind === "comment";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalid(expected: string, received: string): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected,
    received,
    "repair the Tailwind theme or utility source and retry",
  );
}

function limit(label: string, received: number): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the Tailwind theme limit`,
    `${label}=${String(received)}`,
    "reduce the Tailwind theme or utility source and retry",
  );
}
