import {
  contractSuccess,
  parseCssValue,
  type ContractResult,
  type CssDeclaration,
} from "../spec/index.ts";

import {
  cascadeStyleDeclarations,
  type ResolvedStyleDeclaration,
  type StyleCascadeDeclaration,
  type StyleCascadeResult,
} from "./style-cascade.ts";
import { StyleInputError, styleFailure } from "./style-validation.ts";
import {
  composeStyleVariants,
  parseStyleUtilityToken,
  splitStyleUtilityToken,
  type StyleVariantContext,
} from "./style-variants.ts";
import { orderStyleUtilities } from "./style-utility-order.ts";
import type {
  TailwindCustomUtility,
  TailwindTheme,
  TailwindUtilityCompilation,
  TailwindUtilityCompileOptions,
  TailwindUtilityRegistry,
} from "./tailwind-theme.ts";
import type { StyleUtilityRegistration } from "./style-registry.ts";

const freeze = Object.freeze;

export function createTailwindUtilityRegistry(
  themeOrUtilities: TailwindTheme | readonly TailwindCustomUtility[],
): TailwindUtilityRegistry {
  const utilities = "utilities" in themeOrUtilities ? themeOrUtilities.utilities : themeOrUtilities;
  const byPattern = new Map<
    string,
    { readonly index: number; readonly utility: TailwindCustomUtility }
  >();
  for (const [index, utility] of utilities.entries()) {
    const existing = byPattern.get(utility.pattern);
    if (existing === undefined || compareUtilityMatches({ index, utility }, existing) > 0) {
      byPattern.set(utility.pattern, { index, utility });
    }
  }
  const entries = [...byPattern.values()].map(({ utility }) => utility);
  const registrations: StyleUtilityRegistration[] = entries.map((utility) =>
    freeze({
      expansion: utility.declarations
        .map((declaration) => `${declaration.property}: ${declaration.value}`)
        .join("; "),
      name: utility.pattern,
      values: freeze([]),
    }),
  );
  return freeze({
    registrations: freeze(registrations),
    resolve: (token: string) => {
      let body: string;
      try {
        body = splitStyleUtilityToken(token).utility;
      } catch {
        return undefined;
      }
      return findUtilityMatch(body, entries)?.utility;
    },
    utilities: freeze(entries),
  });
}

export const createTailwindUtilityRegistryExtension = createTailwindUtilityRegistry;

export function compileTailwindUtility(
  token: string,
  theme: TailwindTheme,
  options: TailwindUtilityCompileOptions = {},
): ContractResult<TailwindUtilityCompilation> {
  try {
    return contractSuccess(compileTailwindUtilityOrThrow(token, theme, options));
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

export function compileTailwindUtilityOrThrow(
  token: string,
  theme: TailwindTheme,
  options: TailwindUtilityCompileOptions = {},
): TailwindUtilityCompilation {
  if (token.length === 0) invalid("a custom utility token", token);
  const parsed = parseStyleUtilityToken(token, { breakpoints: theme.breakpoints });
  const context = {
    ...options.context,
    breakpoints: { ...theme.breakpoints, ...options.context?.breakpoints },
  };
  const composition = composeStyleVariants(parsed, context);
  if (composition.status === "unsupported") {
    const evaluation = composition.evaluations.at(-1);
    throw new StyleInputError(
      "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      "a runtime-supported custom utility variant",
      `${evaluation?.variant.raw ?? token}: ${evaluation?.reason ?? "unsupported"}`,
      "remove the unsupported variant or provide its runtime evidence",
    );
  }
  const match = findUtilityMatch(parsed.utility, theme.utilities);
  if (match === null) invalid("a recognized SyTUI custom utility", parsed.utility);
  if (composition.status === "inactive") {
    return freeze({
      declarations: freeze([]),
      evaluations: composition.evaluations,
      status: "inactive",
      token,
      utility: parsed.utility,
    });
  }
  const declarations = compileDeclarations(
    match.utility,
    match.candidate,
    theme,
    options.order ?? 0,
  );
  if (declarations.length === 0) invalid("a resolvable custom utility value", parsed.utility);
  return freeze({
    declarations: freeze(declarations),
    evaluations: composition.evaluations,
    status: "active",
    token,
    utility: parsed.utility,
  });
}

export function compileTailwindUtilities(
  tokens: string | readonly string[],
  theme: TailwindTheme,
  context: StyleVariantContext = {},
): ContractResult<StyleCascadeResult> {
  try {
    const values = typeof tokens === "string" ? tokens.split(/\s+/u).filter(Boolean) : [...tokens];
    const ordered = orderStyleUtilities(
      values,
      { breakpoints: theme.breakpoints },
      {
        ...context,
        breakpoints: { ...theme.breakpoints, ...context.breakpoints },
      },
    );
    const declarations: StyleCascadeDeclaration[] = [];
    for (const [index, token] of ordered.entries()) {
      const compiled = compileTailwindUtilityOrThrow(token, theme, { context, order: index });
      declarations.push(...compiled.declarations);
    }
    return contractSuccess(
      cascadeStyleDeclarations(declarations, { origin: "utility", layer: "utility" }),
    );
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

export const resolveTailwindUtilities = compileTailwindUtilities;

interface UtilityCandidate {
  readonly value: string | null;
  readonly modifier: string | null;
  readonly negative: boolean;
}

function findUtilityMatch(
  body: string,
  utilities: readonly TailwindCustomUtility[],
): { readonly utility: TailwindCustomUtility; readonly candidate: UtilityCandidate } | null {
  let winner: {
    readonly candidate: UtilityCandidate;
    readonly index: number;
    readonly utility: TailwindCustomUtility;
  } | null = null;
  for (const [index, utility] of utilities.entries()) {
    const candidate = matchUtility(body, utility);
    if (candidate === null) continue;
    if (
      winner === null ||
      compareUtilityMatches({ index, utility }, { index: winner.index, utility: winner.utility }) >
        0
    ) {
      winner = { candidate, index, utility };
    }
  }
  return winner === null ? null : { candidate: winner.candidate, utility: winner.utility };
}

function compareUtilityMatches(
  left: { readonly index: number; readonly utility: TailwindCustomUtility },
  right: { readonly index: number; readonly utility: TailwindCustomUtility },
): number {
  // Exact declarations are more specific than functional wildcard patterns.
  const exact = Number(!left.utility.functional) - Number(!right.utility.functional);
  if (exact !== 0) return exact;

  // A longer prefix is the narrower match (`foo-bar-*` beats `foo-*`).
  const prefix = left.utility.name.length - right.utility.name.length;
  if (prefix !== 0) return prefix;

  // CSS source order makes later declarations win. The index tie-break keeps
  // manually assembled registries deterministic when sourceOrder is equal.
  return left.utility.sourceOrder - right.utility.sourceOrder || left.index - right.index;
}

function matchUtility(body: string, utility: TailwindCustomUtility): UtilityCandidate | null {
  if (!utility.functional)
    return body === utility.name ? { modifier: null, negative: false, value: null } : null;
  let negative = false;
  let value = body;
  if (value.startsWith("-")) {
    negative = true;
    value = value.slice(1);
  }
  if (!value.startsWith(`${utility.name}-`)) return null;
  const suffix = value.slice(utility.name.length + 1);
  if (suffix.length === 0) return { modifier: null, negative, value: null };
  const hasModifier = utility.declarations.some((declaration) =>
    declaration.value.includes("--modifier("),
  );
  const parts = hasModifier ? splitModifier(suffix) : { value: suffix, modifier: null };
  return { modifier: parts.modifier, negative, value: parts.value };
}

function compileDeclarations(
  utility: TailwindCustomUtility,
  candidate: UtilityCandidate,
  theme: TailwindTheme,
  order: number,
): readonly ResolvedStyleDeclaration[] {
  const result: ResolvedStyleDeclaration[] = [];
  let resolvedValue = false;
  for (const declaration of utility.declarations) {
    const compiled = compileDeclaration(declaration, candidate, theme);
    if (compiled === null) continue;
    if (compiled.usedValue) resolvedValue = true;
    result.push(
      freeze({
        ...compiled.declaration,
        important: compiled.declaration.important === true,
        layer: "utility",
        order,
        origin: "utility",
        specificity: { classLike: 0, id: 0, type: 0 },
      }),
    );
  }
  if (utility.functional && !resolvedValue)
    invalid("a resolvable @value custom utility", utility.pattern);
  return result;
}

function compileDeclaration(
  declaration: CssDeclaration,
  candidate: UtilityCandidate,
  theme: TailwindTheme,
): { readonly declaration: StyleCascadeDeclaration; readonly usedValue: boolean } | null {
  const calls = findCalls(declaration.value);
  let rendered = declaration.value;
  let usedValue = false;
  for (const call of calls) {
    const isValue = call.name === "--value";
    const resolved = resolveCall(
      call.arguments,
      isValue ? candidate.value : candidate.modifier,
      theme,
    );
    if (resolved === null) return null;
    if (isValue) {
      usedValue = true;
      rendered = rendered.replace(call.raw, candidate.negative ? negateValue(resolved) : resolved);
    } else {
      rendered = rendered.replace(call.raw, resolved);
    }
  }
  if (rendered.includes("--value(") || rendered.includes("--modifier("))
    invalid("resolved custom utility functions", rendered);
  const parsed = parseCssValue(rendered);
  if (!parsed.ok) invalid("a valid resolved custom utility declaration", rendered);
  return {
    declaration: freeze({
      ...declaration,
      parsed: parsed.value,
      rawValue: rendered,
      value: rendered,
      valueEnd: rendered.length,
      valueStart: 0,
    }),
    usedValue,
  };
}

interface FunctionCall {
  readonly name: "--value" | "--modifier";
  readonly raw: string;
  readonly arguments: readonly string[];
}

function findCalls(value: string): readonly FunctionCall[] {
  const calls: FunctionCall[] = [];
  for (const name of ["--value", "--modifier"] as const) {
    let offset = 0;
    while (true) {
      const start = value.indexOf(`${name}(`, offset);
      if (start < 0) break;
      const end = matchingParen(value, start + name.length);
      const raw = value.slice(start, end + 1);
      calls.push(
        freeze({ arguments: splitArguments(value.slice(start + name.length + 1, end)), name, raw }),
      );
      offset = end + 1;
    }
  }
  return calls.toSorted((left, right) => value.indexOf(left.raw) - value.indexOf(right.raw));
}

function matchingParen(value: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < value.length; index += 1) {
    const character = value[index];
    if (quote !== null) {
      if (character === quote && value[index - 1] !== "\\") quote = null;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  invalid("closed custom utility function", value);
}

function splitArguments(value: string): readonly string[] {
  const result: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "(") depth += 1;
    else if (value[index] === ")") depth -= 1;
    else if (value[index] === "," && depth === 0) {
      result.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  result.push(value.slice(start).trim());
  return freeze(result);
}

function resolveCall(
  argumentsList: readonly string[],
  candidate: string | null,
  theme: TailwindTheme,
): string | null {
  for (const argument of argumentsList) {
    const value = resolveArgument(argument, candidate, theme);
    if (value !== null) return value;
  }
  return null;
}

function resolveArgument(
  argument: string,
  candidate: string | null,
  theme: TailwindTheme,
): string | null {
  const value = argument.trim();
  if (value.startsWith("--default(") && value.endsWith(")")) {
    return candidate === null ? value.slice(10, -1).trim() : null;
  }
  if (candidate === null) return null;
  if (
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    const literal = value.slice(1, -1);
    return candidate === literal ? literal : null;
  }
  if (value.startsWith("--")) return theme.resolve(value.replace(/-\*$/u, ""), candidate);
  if (value === "ratio")
    return /^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/u.test(candidate) ? candidate : null;
  if (value === "number") return /^\d+(?:\.\d+)?$/u.test(candidate) ? candidate : null;
  if (value === "integer") return /^\d+$/u.test(candidate) ? candidate : null;
  if (value === "percentage") return /^\d+(?:\.\d+)?%$/u.test(candidate) ? candidate : null;
  const arbitrary = /^\[([^\]]+)\]$/u.exec(value);
  if (arbitrary !== null) {
    if (!candidate.startsWith("[") || !candidate.endsWith("]")) return null;
    const type = arbitrary[1];
    const inner = candidate.slice(1, -1).replaceAll("_", " ");
    if (type === "number" && !/^\d+(?:\.\d+)?$/u.test(inner)) return null;
    if (type === "integer" && !/^\d+$/u.test(inner)) return null;
    return inner;
  }
  return null;
}

function negateValue(value: string): string {
  if (value.startsWith("-")) return value.slice(1);
  if (/^\d/.test(value)) return `-${value}`;
  return `calc(-1 * (${value}))`;
}

function splitModifier(value: string): {
  readonly value: string;
  readonly modifier: string | null;
} {
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "[" || character === "(") depth += 1;
    else if (character === "]" || character === ")") depth -= 1;
    else if (character === "/" && depth === 0) {
      const base = value.slice(0, index);
      const modifier = value.slice(index + 1);
      if (base.length === 0 || modifier.length === 0)
        invalid("a non-empty custom utility modifier", value);
      return { modifier, value: base };
    }
  }
  return { modifier: null, value };
}

function invalid(expected: string, received: string): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected,
    received,
    "repair the Tailwind theme or utility source and retry",
  );
}
