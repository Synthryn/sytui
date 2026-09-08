import { tokenizeCss } from "@sytui/spec";

import type { ColorDepth, StyleEnvironment, StyleState, StyleVariantAttributes } from "./style.ts";
import { invalid, limit, validateUtilityToken } from "./style-validation.ts";
import { validateVariantContext } from "./style-variant-validation.ts";
import {
  DEFAULT_STYLE_BREAKPOINTS,
  DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
  PSEUDO_VARIANT_REASONS,
  PSEUDO_VARIANTS,
  MAPPED_UNSUPPORTED_VARIANT_NAMES,
  SIMPLE_VARIANT_KINDS,
  STATE_VARIANTS,
  TAILWIND_VARIANT_CASCADE_ORDER,
  UNSUPPORTED_VARIANT_NAMES,
  UNSUPPORTED_VARIANT_REASON,
} from "./style-variant-tables.ts";
import {
  hasVariantValue,
  invalidVariant,
  splitAttributePredicate,
  stateValueKey,
  variant,
} from "./style-variant-primitives.ts";

export {
  DEFAULT_STYLE_BREAKPOINTS,
  DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
} from "./style-variant-tables.ts";

/** Maximum number of prefixes accepted on one utility. */
export const MAX_STYLE_VARIANTS = 16;
/** Maximum source length retained for one arbitrary selector/condition. */
export const MAX_STYLE_ARBITRARY_VARIANT_LENGTH = 128;

export type StyleVariantKind =
  | "arbitrary"
  | "aria"
  | "capability"
  | "condition"
  | "container"
  | "dark"
  | "data"
  | "direction"
  | "group"
  | "has"
  | "motion"
  | "peer"
  | "pseudo"
  | "responsive"
  | "state"
  | "supports"
  | "unsupported";

/** One validated Tailwind-like prefix. */
export interface ParsedStyleVariant {
  readonly raw: string;
  readonly kind: StyleVariantKind;
  /** The semantic name, such as `hover`, `sm`, or `expanded`. */
  readonly name: string;
  /** A bounded payload for attribute, breakpoint, or arbitrary variants. */
  readonly value: string | null;
  /** Selector text retained only for arbitrary selector variants. */
  readonly selector: string | null;
}

/** A utility body and its prefixes, split without losing nested colons. */
export interface ParsedStyleUtility {
  readonly raw: string;
  readonly utility: string;
  readonly variants: readonly ParsedStyleVariant[];
  readonly canonical: string;
}

export interface StyleVariantParseOptions {
  readonly breakpoints?: Readonly<Record<string, number>>;
}

export interface SplitStyleUtility {
  readonly prefixes: readonly string[];
  readonly utility: string;
}

export interface StyleVariantRelationshipContext {
  readonly state?: Readonly<Record<string, boolean | undefined>>;
  readonly aria?: StyleVariantAttributes;
  readonly data?: StyleVariantAttributes;
  readonly selectors?: readonly string[];
}

/** Evidence available to the variant evaluator. Missing evidence is not truth. */
export interface StyleVariantContext {
  readonly colorScheme?: "dark" | "light";
  readonly colorDepth?: ColorDepth;
  readonly mouse?: boolean;
  readonly reducedMotion?: boolean;
  readonly direction?: "ltr" | "rtl";
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly containerWidth?: number;
  readonly containerHeight?: number;
  readonly containerName?: string;
  readonly conditions?: ReadonlySet<string> | readonly string[];
  readonly supports?: ReadonlySet<string> | readonly string[];
  readonly arbitrary?: ReadonlySet<string> | readonly string[];
  readonly breakpoints?: Readonly<Record<string, number>>;
  readonly containerBreakpoints?: Readonly<Record<string, number>>;
  readonly state?: Readonly<Record<string, boolean | undefined>>;
  readonly group?: StyleVariantRelationshipContext;
  readonly peer?: StyleVariantRelationshipContext;
  readonly has?: ReadonlySet<string> | readonly string[];
  readonly aria?: StyleVariantAttributes;
  readonly data?: StyleVariantAttributes;
}

export type StyleVariantStatus = "active" | "inactive" | "unsupported";

/** One evaluated prefix, including an explicit unsupported reason. */
export interface StyleVariantEvaluation {
  readonly variant: ParsedStyleVariant;
  readonly status: StyleVariantStatus;
  readonly reason: string | null;
}

/** Deterministic composition result for a complete prefix chain. */
export interface StyleVariantComposition {
  readonly utility: ParsedStyleUtility;
  readonly evaluations: readonly StyleVariantEvaluation[];
  readonly status: StyleVariantStatus;
}

/**
 * Parse a complete utility token. Colons inside arbitrary brackets/functions
 * remain part of that variant instead of becoming accidental prefixes.
 */
export function parseStyleUtilityToken(
  token: string,
  options: StyleVariantParseOptions = {},
): ParsedStyleUtility {
  validateUtilityToken(token);
  const split = splitStyleUtilityToken(token);
  if (split.prefixes.length > MAX_STYLE_VARIANTS) {
    limit("style variant count", split.prefixes.length);
  }
  const variants = split.prefixes.map((prefix) => parseStyleVariant(prefix, options));
  return Object.freeze({
    raw: token,
    utility: split.utility,
    variants: Object.freeze(variants),
    canonical: `${variants.map((entry) => entry.raw).join(":")}${variants.length > 0 ? ":" : ""}${split.utility}`,
  });
}

/** Compatibility spelling for callers that name the parser after variants. */
export const parseStyleVariantChain = parseStyleUtilityToken;
/** Compatibility spelling for callers that parse a class utility directly. */
export const parseStyleUtility = parseStyleUtilityToken;

/** Return the stable Tailwind registration rank used for utility stacking. */
export function styleVariantCascadeOrder(
  parsed: Pick<ParsedStyleVariant, "kind" | "name">,
): number {
  if (parsed.kind === "container") return TAILWIND_VARIANT_CASCADE_ORDER.container;
  if (parsed.kind === "responsive") {
    if (parsed.name.startsWith("max:")) return TAILWIND_VARIANT_CASCADE_ORDER.max;
    if (parsed.name.startsWith("min:")) return TAILWIND_VARIANT_CASCADE_ORDER.min;
    return TAILWIND_VARIANT_CASCADE_ORDER[parsed.name] ?? TAILWIND_VARIANT_CASCADE_ORDER.min;
  }
  const exact = TAILWIND_VARIANT_CASCADE_ORDER[parsed.name];
  if (exact !== undefined) return exact;
  if (parsed.kind === "group") return TAILWIND_VARIANT_CASCADE_ORDER.group;
  if (parsed.kind === "peer") return TAILWIND_VARIANT_CASCADE_ORDER.peer;
  if (parsed.kind === "has") return TAILWIND_VARIANT_CASCADE_ORDER.has;
  if (parsed.kind === "aria") return TAILWIND_VARIANT_CASCADE_ORDER.aria;
  if (parsed.kind === "data") return TAILWIND_VARIANT_CASCADE_ORDER.data;
  if (parsed.kind === "supports") return TAILWIND_VARIANT_CASCADE_ORDER.supports;
  if (parsed.kind === "arbitrary" || parsed.kind === "unsupported") return 1_000;
  return 290;
}

/** Resolve a built-in breakpoint value for value-aware cascade ordering. */
export function styleVariantCascadeValue(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
): number | null {
  if (parsed.kind === "container")
    return breakpointValue(parsed, {
      ...DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
      ...context.containerBreakpoints,
    });
  return parsed.kind === "responsive"
    ? breakpointValue(parsed, { ...DEFAULT_STYLE_BREAKPOINTS, ...context.breakpoints })
    : null;
}

/** Return whether a parsed prefix is a canonical mapping diagnostic. */
export function isMappedUnsupportedStyleVariant(
  parsed: Pick<ParsedStyleVariant, "name"> | undefined,
): boolean {
  return parsed !== undefined && MAPPED_UNSUPPORTED_VARIANT_NAMES.has(parsed.name);
}

/** Split a token for alias expansion before semantic variant admission. */
export function splitStyleUtilityToken(token: string): SplitStyleUtility {
  validateUtilityToken(token);
  const parts = splitTopLevel(token);
  const utility = parts.pop();
  if (utility === undefined || utility.length === 0) {
    invalid("a utility name after variants", token);
  }
  return Object.freeze({ prefixes: Object.freeze(parts), utility });
}

/** Parse one prefix without evaluating runtime state. */
export function parseStyleVariant(
  prefix: string,
  options: StyleVariantParseOptions = {},
): ParsedStyleVariant {
  if (typeof prefix !== "string" || prefix.length === 0) {
    invalidVariant(prefix);
  }

  const arbitrary = parseArbitrary(prefix);
  if (arbitrary !== null) return arbitrary;
  const simple = parseSimpleVariant(prefix);
  if (simple !== null) return simple;
  const structured = parseStructuredVariant(prefix, options);
  if (structured !== null) return structured;
  invalidVariant(prefix);
}

function parseSimpleVariant(prefix: string): ParsedStyleVariant | null {
  if (isUnsupportedVariant(prefix)) return parseUnsupportedVariant(prefix);
  const kind = SIMPLE_VARIANT_KINDS.get(prefix);
  if (kind !== undefined) {
    const name = prefix === "reduced-motion" ? "motion-reduce" : prefix;
    return variant(prefix, kind, name, null);
  }
  if (PSEUDO_VARIANTS.has(prefix)) return variant(prefix, "pseudo", prefix, null);
  return STATE_VARIANTS.has(prefix) ? variant(prefix, "state", prefix, null) : null;
}

function parseStructuredVariant(
  prefix: string,
  options: StyleVariantParseOptions,
): ParsedStyleVariant | null {
  const responsive = parseResponsive(prefix, options.breakpoints);
  if (responsive !== null) return responsive;
  const container = parseContainer(prefix);
  if (container !== null) return container;
  const group = parseRelationship(prefix, "group");
  if (group !== null) return group;
  const peer = parseRelationship(prefix, "peer");
  if (peer !== null) return peer;
  if (prefix === "has" || prefix.startsWith("has-")) return parseHasVariant(prefix);
  if (prefix === "aria" || prefix.startsWith("aria-")) return parseAttributeVariant(prefix, "aria");
  if (prefix === "data" || prefix.startsWith("data-")) return parseAttributeVariant(prefix, "data");
  if (prefix === "supports" || prefix.startsWith("supports-")) return parseSupportsVariant(prefix);
  if (isUnsupportedVariant(prefix)) return parseUnsupportedVariant(prefix);
  return prefix.startsWith("@") ? parseAtVariant(prefix) : null;
}

function parseHasVariant(prefix: string): ParsedStyleVariant {
  const value = prefix === "has" ? "*" : parsePredicatePayload(prefix.slice(4), prefix);
  return variant(prefix, "has", prefix, value, selectorPayload(value));
}

function parseAttributeVariant(prefix: string, kind: "aria" | "data"): ParsedStyleVariant {
  const value = prefix === kind ? "*" : parseAttributePayload(prefix.slice(5), prefix, kind);
  return variant(prefix, kind, prefix, value, null);
}

function parseSupportsVariant(prefix: string): ParsedStyleVariant {
  const value = prefix === "supports" ? "*" : parseConditionPayload(prefix.slice(9), prefix);
  return variant(prefix, "supports", prefix, value, null);
}

/** Evaluate a parsed prefix against bounded terminal/style evidence. */
export function evaluateStyleVariant(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
): StyleVariantEvaluation {
  validateVariantContext(context);
  return evaluateStyleVariantUnchecked(parsed, context);
}

function evaluateStyleVariantUnchecked(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
): StyleVariantEvaluation {
  const inactive = (reason: string): StyleVariantEvaluation =>
    Object.freeze({ variant: parsed, status: "inactive", reason });
  const unsupported = (reason: string): StyleVariantEvaluation =>
    Object.freeze({ variant: parsed, status: "unsupported", reason });
  const active = (): StyleVariantEvaluation =>
    Object.freeze({ variant: parsed, status: "active", reason: null });

  switch (parsed.kind) {
    case "dark":
      return evaluateDark(context, active, inactive, unsupported);
    case "direction":
      return evaluateDirection(parsed, context, active, inactive, unsupported);
    case "motion":
      return evaluateMotion(parsed, context, active, inactive, unsupported);
    case "capability":
      return evaluateCapability(parsed.name, context, active, inactive, unsupported);
    case "state":
      return evaluateState(parsed, context, active, inactive, unsupported);
    case "responsive":
      return evaluateBreakpoint(
        parsed,
        context.viewportWidth,
        { ...DEFAULT_STYLE_BREAKPOINTS, ...context.breakpoints },
        active,
        inactive,
        unsupported,
      );
    case "container":
      return evaluateContainer(parsed, context, active, inactive, unsupported);
    case "unsupported":
      return unsupported(UNSUPPORTED_VARIANT_REASON);
    case "condition":
      return hasVariantValue(context.conditions, parsed.name)
        ? active()
        : inactive("named condition is inactive");
    case "group":
      return evaluateRelationship(parsed, context.group, active, inactive, unsupported);
    case "peer":
      return evaluateRelationship(parsed, context.peer, active, inactive, unsupported);
    case "pseudo":
      return unsupported(
        PSEUDO_VARIANT_REASONS[parsed.name] ?? "browser pseudo-element semantics are unavailable",
      );
    case "has":
      return unsupported(
        parsed.value === "*"
          ? "has relationship requires an executable selector predicate"
          : "has relationship evidence is unavailable",
      );
    case "aria":
      return unsupported("ARIA predicates are not wired to a Rust style runtime");
    case "data":
      return evaluateAttribute(parsed, context.data, "data", active, inactive, unsupported);
    case "supports":
      return unsupported("feature-support predicates are not wired to a Rust style runtime");
    case "arbitrary":
      return unsupported("arbitrary selectors are not evaluated by the cell runtime");
  }
}

/** Evaluate all prefixes in source order, stopping at the first inactive branch. */
export function composeStyleVariants(
  utility: ParsedStyleUtility | readonly string[],
  context: StyleVariantContext,
): StyleVariantComposition {
  validateVariantContext(context);
  const parsed = isParsedStyleUtility(utility) ? utility : parseStyleVariantArray(utility);
  const evaluations: StyleVariantEvaluation[] = [];
  // Local state is the outer gate. This preserves a fallback when a later
  // capability or relationship variant cannot be observed by the runtime.
  const stateEvaluations = new Map<ParsedStyleVariant, StyleVariantEvaluation>();
  for (const current of parsed.variants) {
    if (current.kind !== "state") continue;
    const evaluation = evaluateStyleVariantUnchecked(current, context);
    if (evaluation.status !== "active") {
      return Object.freeze({
        utility: parsed,
        evaluations: Object.freeze([evaluation]),
        status: evaluation.status,
      });
    }
    stateEvaluations.set(current, evaluation);
  }
  for (const current of parsed.variants) {
    const evaluation =
      stateEvaluations.get(current) ?? evaluateStyleVariantUnchecked(current, context);
    evaluations.push(evaluation);
    if (evaluation.status !== "active") {
      return Object.freeze({
        utility: parsed,
        evaluations: Object.freeze(evaluations),
        status: evaluation.status,
      });
    }
  }
  return Object.freeze({
    utility: parsed,
    evaluations: Object.freeze(evaluations),
    status: "active",
  });
}

/** Alias for consumers that describe composition as matching. */
export const evaluateStyleVariants = composeStyleVariants;

function isParsedStyleUtility(
  value: ParsedStyleUtility | readonly string[],
): value is ParsedStyleUtility {
  return !Array.isArray(value);
}

function parseStyleVariantArray(prefixes: readonly string[]): ParsedStyleUtility {
  if (prefixes.length > MAX_STYLE_VARIANTS) limit("style variant count", prefixes.length);
  const variants: ParsedStyleVariant[] = [];
  for (const prefix of prefixes) {
    validateUtilityToken(prefix);
    variants.push(parseStyleVariant(prefix));
  }
  const canonical = variants.map((entry) => entry.raw).join(":");
  return Object.freeze({
    raw: canonical,
    utility: "",
    variants: Object.freeze(variants),
    canonical,
  });
}

/** Build evaluator evidence from the existing style compiler inputs. */
export function styleVariantContext(
  state: StyleState,
  capabilities: {
    readonly colorDepth: ColorDepth;
    readonly mouse: boolean;
    readonly reducedMotion: boolean;
  },
  environment: StyleEnvironment,
  conditions: ReadonlySet<string>,
): StyleVariantContext {
  const localState = Object.fromEntries(
    Object.entries(state).filter(([, value]) => typeof value === "boolean"),
  ) as Readonly<Record<string, boolean>>;
  return Object.freeze({
    colorScheme: environment.colorScheme ?? "dark",
    colorDepth: capabilities.colorDepth,
    mouse: capabilities.mouse,
    reducedMotion: capabilities.reducedMotion,
    direction: environment.direction,
    viewportWidth: environment.viewportWidth ?? environment.viewport?.width,
    viewportHeight: environment.viewportHeight ?? environment.viewport?.height,
    containerWidth: environment.containerWidth ?? environment.container?.width,
    containerHeight: environment.containerHeight ?? environment.container?.height,
    containerName: environment.container?.name,
    conditions,
    supports: environment.supports,
    arbitrary: environment.arbitrary,
    breakpoints: environment.breakpoints,
    containerBreakpoints: environment.containerBreakpoints,
    state: localState,
    group: state.group,
    peer: state.peer,
    has: state.has,
    aria: state.aria,
    data: state.data,
  });
}

function splitTopLevel(token: string): string[] {
  const parts: string[] = [];
  let start = 0;
  const stack: string[] = [];
  let escaped = false;
  let quote: string | null = null;
  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "[" || character === "(" || character === "{") {
      stack.push(character);
      continue;
    }
    if (character === "]" || character === ")" || character === "}") {
      const expected = character === "]" ? "[" : character === ")" ? "(" : "{";
      if (stack.pop() !== expected) invalidVariant(token);
      continue;
    }
    if (character === ":" && stack.length === 0) {
      const part = token.slice(start, index);
      if (part.length === 0) invalidVariant(token);
      parts.push(part);
      start = index + 1;
    }
  }
  if (escaped || quote !== null || stack.length > 0) invalidVariant(token);
  const final = token.slice(start);
  if (final.length === 0) invalid("a utility name after variants", token);
  parts.push(final);
  return parts;
}

function parseArbitrary(prefix: string): ParsedStyleVariant | null {
  if (!prefix.startsWith("[")) return null;
  if (!prefix.endsWith("]")) invalidVariant(prefix);
  const value = prefix.slice(1, -1);
  validateArbitraryCss(value, prefix);
  return variant(prefix, "arbitrary", prefix, value, value);
}

function parseResponsive(
  prefix: string,
  breakpoints: Readonly<Record<string, number>> | undefined,
): ParsedStyleVariant | null {
  if (
    Object.hasOwn(DEFAULT_STYLE_BREAKPOINTS, prefix) ||
    Object.hasOwn(breakpoints ?? {}, prefix)
  ) {
    return variant(prefix, "responsive", prefix, null);
  }
  const named = /^(min|max)-([A-Za-z0-9]+)$/u.exec(prefix);
  if (named !== null) {
    const value = named[2];
    if (value !== undefined && /^[A-Za-z0-9_-]{1,127}$/u.test(value)) {
      return variant(prefix, "responsive", `${named[1]}:${value}`, null);
    }
    invalidVariant(prefix);
  }
  const match = /^(min|max)-\[(.*)\]$/u.exec(prefix);
  if (match === null) return null;
  const value = match[2];
  if (value === undefined) invalidVariant(prefix);
  parseBreakpointValue(value, prefix);
  return variant(prefix, "responsive", `${match[1]}:${value}`, null);
}

function parseContainer(prefix: string): ParsedStyleVariant | null {
  if (!prefix.startsWith("@")) return null;
  const rawBody = prefix.slice(1);
  const separator = rawBody.indexOf("/");
  const body = separator < 0 ? rawBody : rawBody.slice(0, separator);
  const containerName = separator < 0 ? null : rawBody.slice(separator + 1);
  if (containerName !== null && !/^[A-Za-z0-9_.-]{1,127}$/u.test(containerName)) {
    invalidVariant(prefix);
  }
  if (
    body === "container" ||
    body.startsWith("min-") ||
    body.startsWith("max-") ||
    body.startsWith("[")
  ) {
    const value = body === "container" ? "*" : parseContainerPayload(body, prefix);
    return variant(prefix, "container", value, containerName);
  }
  if (Object.hasOwn(DEFAULT_STYLE_CONTAINER_BREAKPOINTS, body)) {
    return variant(prefix, "container", body, containerName);
  }
  return null;
}

function parseAtVariant(prefix: string): ParsedStyleVariant {
  const body = prefix.slice(1);
  const container = parseContainer(prefix);
  if (container !== null) return container;
  if (UNSUPPORTED_VARIANT_NAMES.has(prefix) || body === "max" || body === "min") {
    return variant(prefix, "unsupported", prefix, null);
  }
  if (body.length === 0 || body.includes(":") || body.includes("/")) invalidVariant(prefix);
  if (!/^[A-Za-z0-9][A-Za-z0-9._+/-]{0,127}$/u.test(body)) {
    invalid("a safe theme condition name", body);
  }
  return variant(prefix, "condition", body, null);
}

function isUnsupportedVariant(prefix: string): boolean {
  if (UNSUPPORTED_VARIANT_NAMES.has(prefix)) return true;
  return /^(?:in|not|nth|nth-last|nth-of-type|nth-last-of-type)-/u.test(prefix);
}

function parseUnsupportedVariant(prefix: string): ParsedStyleVariant {
  if (prefix.startsWith("not-")) {
    const nested = prefix.slice(4);
    if (nested.length === 0) invalidVariant(prefix);
    parseStyleVariant(nested);
  }
  if (UNSUPPORTED_VARIANT_NAMES.has(prefix)) return variant(prefix, "unsupported", prefix, null);
  const bracket = prefix.indexOf("[");
  if (bracket >= 0) {
    if (!prefix.endsWith("]")) invalidVariant(prefix);
    validateArbitraryCss(prefix.slice(bracket + 1, -1), prefix);
  } else if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/u.test(prefix)) {
    invalidVariant(prefix);
  }
  return variant(prefix, "unsupported", prefix, null);
}

function parseRelationship(prefix: string, kind: "group" | "peer"): ParsedStyleVariant | null {
  if (prefix !== kind && !prefix.startsWith(`${kind}-`)) return null;
  const payload = prefix === kind ? "*" : prefix.slice(kind.length + 1);
  const value =
    payload === "*"
      ? "*"
      : payload.startsWith("aria-")
        ? `aria:${parseAttributePayload(payload.slice(5), prefix, "aria")}`
        : payload.startsWith("data-")
          ? `data:${parseAttributePayload(payload.slice(5), prefix, "data")}`
          : parsePredicatePayload(payload, prefix);
  return variant(prefix, kind, prefix, value, selectorPayload(value));
}

function parsePredicatePayload(payload: string, prefix: string): string {
  if (payload === "") invalidVariant(prefix);
  if (payload.startsWith("[")) {
    if (!payload.endsWith("]")) invalidVariant(prefix);
    const value = payload.slice(1, -1);
    validateArbitraryCss(value, prefix);
    return value;
  }
  if (!/^[A-Za-z0-9_-]+$/u.test(payload)) invalidVariant(prefix);
  return payload;
}

function parseAttributePayload(payload: string, prefix: string, kind: "aria" | "data"): string {
  if (payload === "") invalidVariant(prefix);
  if (payload.startsWith("[")) {
    if (!payload.endsWith("]")) invalidVariant(prefix);
    const value = payload.slice(1, -1);
    if (!/^[A-Za-z_][A-Za-z0-9_.:-]*(?:=[^\s\]"']+)?$/u.test(value)) invalidVariant(prefix);
    return value;
  }
  if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/u.test(payload)) invalidVariant(prefix);
  return kind === "aria" ? payload : payload;
}

function parseConditionPayload(payload: string, prefix: string): string {
  if (payload.startsWith("[")) {
    if (!payload.endsWith("]")) invalidVariant(prefix);
    const value = payload.slice(1, -1);
    validateArbitraryCss(value, prefix);
    return value;
  }
  if (payload.length === 0 || !/^[A-Za-z0-9_.:-]+$/u.test(payload)) invalidVariant(prefix);
  return payload;
}

function parseContainerPayload(payload: string, prefix: string): string {
  if (payload.startsWith("[")) {
    if (!payload.endsWith("]")) invalidVariant(prefix);
    const value = payload.slice(1, -1);
    parseBreakpointValue(value, prefix);
    return value;
  }
  const match = /^(min|max)-(.+)$/u.exec(payload);
  if (match !== null) {
    const value = match[2];
    if (value === undefined) invalidVariant(prefix);
    const normalized = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
    parseBreakpointReference(normalized, prefix);
    return `${match[1]}:${normalized}`;
  }
  if (/^[A-Za-z0-9_-]{1,127}$/u.test(payload)) return payload;
  invalidVariant(prefix);
}

function parseBreakpointValue(value: string, prefix: string): number {
  const match = /^(-?\d+(?:\.\d+)?)(px|rem|em)?$/u.exec(value);
  if (match === null) invalidVariant(prefix);
  const amount = Number(match[1]);
  const unit = match[2] ?? "px";
  const pixels = unit === "px" ? amount : amount * 16;
  if (!Number.isFinite(pixels) || pixels < 0 || pixels > 65_536) invalidVariant(prefix);
  return pixels;
}

function parseBreakpointReference(value: string, prefix: string): number | null {
  if (Object.hasOwn(DEFAULT_STYLE_BREAKPOINTS, value)) {
    return DEFAULT_STYLE_BREAKPOINTS[value] ?? invalidVariant(prefix);
  }
  if (/^[A-Za-z0-9_-]{1,127}$/u.test(value)) return null;
  return parseBreakpointValue(value, prefix);
}

function validateArbitraryCss(value: string, prefix: string): void {
  if (value.length === 0 || value.length > MAX_STYLE_ARBITRARY_VARIANT_LENGTH) {
    invalidVariant(prefix);
  }
  if (value.includes("{") || value.includes("}")) invalidVariant(prefix);
  const parsed = tokenizeCss(value, {
    maxBytes: MAX_STYLE_ARBITRARY_VARIANT_LENGTH,
    maxTokenBytes: MAX_STYLE_ARBITRARY_VARIANT_LENGTH,
  });
  if (!parsed.ok) invalidVariant(`${prefix} (${parsed.error.code})`);
}

function selectorPayload(value: string): string | null {
  return value === "*" || value.includes("=") ? null : value;
}

function evaluateDark(
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.colorScheme === undefined) return unsupported("color-scheme evidence is unavailable");
  return context.colorScheme === "dark" ? active() : inactive("color scheme is light");
}

function evaluateDirection(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.direction === undefined) return unsupported("text direction evidence is unavailable");
  return context.direction === parsed.name ? active() : inactive("text direction does not match");
}

function evaluateMotion(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.reducedMotion === undefined) {
    return unsupported("motion preference evidence is unavailable");
  }
  return (parsed.name === "motion-reduce") === context.reducedMotion
    ? active()
    : inactive("motion preference does not match");
}

function evaluateState(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.state === undefined) return unsupported("local state evidence is unavailable");
  const stateKey = stateValueKey(parsed.name);
  const state = Object.hasOwn(context.state, parsed.name)
    ? context.state[parsed.name]
    : context.state[stateKey];
  return state === true ? active() : inactive("local state is inactive");
}

function evaluateCapability(
  name: string,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (name === "mouse") {
    return context.mouse === undefined
      ? unsupported("mouse capability evidence is unavailable")
      : context.mouse
        ? active()
        : unsupported("mouse capability is inactive");
  }
  if (context.colorDepth === undefined) {
    return unsupported("color-depth capability evidence is unavailable");
  }
  const expected = name === "mono" ? "monochrome" : name;
  return context.colorDepth === expected
    ? active()
    : unsupported("color-depth capability does not match");
}

function evaluateBreakpoint(
  parsed: ParsedStyleVariant,
  width: number | undefined,
  breakpoints: Readonly<Record<string, number>>,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (width === undefined) return unsupported("responsive measurement is unavailable");
  const breakpoint = breakpointValue(parsed, breakpoints);
  if (breakpoint === null) return unsupported("responsive breakpoint is unavailable");
  const isMax = parsed.name.startsWith("max:");
  return (isMax ? width < breakpoint : width >= breakpoint)
    ? active()
    : inactive("responsive breakpoint is inactive");
}

function evaluateContainer(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (parsed.value !== null) {
    if (context.containerName === undefined) {
      return unsupported("named container evidence is unavailable");
    }
    if (context.containerName !== parsed.value) {
      return inactive("named container does not match");
    }
  }
  return evaluateBreakpoint(
    parsed,
    context.containerWidth,
    {
      ...DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
      ...context.containerBreakpoints,
    },
    active,
    inactive,
    unsupported,
  );
}

function breakpointValue(
  parsed: ParsedStyleVariant,
  breakpoints: Readonly<Record<string, number>>,
): number | null {
  if (parsed.name.startsWith("min:") || parsed.name.startsWith("max:")) {
    const value = parsed.name.slice(parsed.name.indexOf(":") + 1);
    if (breakpoints[value] !== undefined) return breakpoints[value];
    if (Object.hasOwn(DEFAULT_STYLE_BREAKPOINTS, value)) {
      return DEFAULT_STYLE_BREAKPOINTS[value] ?? null;
    }
    return /^-?\d+(?:\.\d+)?(?:px|rem|em)?$/u.test(value)
      ? parseBreakpointValue(value, parsed.raw)
      : null;
  }
  if (breakpoints[parsed.name] !== undefined) return breakpoints[parsed.name];
  return /^-?\d+(?:\.\d+)?(?:px|rem|em)?$/u.test(parsed.name)
    ? parseBreakpointValue(parsed.name, parsed.raw)
    : null;
}

function evaluateRelationship(
  parsed: ParsedStyleVariant,
  relationship: StyleVariantRelationshipContext | undefined,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (relationship === undefined) {
    return unsupported(`${parsed.kind} relationship evidence is unavailable`);
  }
  if (parsed.value === "*") {
    return unsupported(`${parsed.kind} relationship requires an executable predicate`);
  }
  if (parsed.value?.startsWith("aria:") === true || parsed.value?.startsWith("data:") === true) {
    const separator = parsed.value.indexOf(":");
    const attributeKind = parsed.value.slice(0, separator);
    const attribute = parsed.value.slice(separator + 1);
    if (attributeKind === "aria") {
      return unsupported("ARIA relationship predicates are not wired to a Rust style runtime");
    }
    if (!attribute.includes("=")) {
      return unsupported(`${parsed.kind} data predicates require data-[key=value]`);
    }
    const [name, expected] = splitAttributePredicate(attribute);
    const kind = attributeKind === "aria" ? "aria" : "data";
    const values = kind === "aria" ? relationship.aria : relationship.data;
    if (name === null) {
      return evaluateAttributeValue(values, attribute, null, kind, active, inactive);
    }
    return evaluateAttributeValue(values, name, expected, kind, active, inactive);
  }
  const [attribute, expected] = splitAttributePredicate(parsed.value ?? "");
  if (attribute !== null) {
    const values = relationship.aria ?? relationship.data;
    return evaluateAttributeValue(values, attribute, expected, "data", active, inactive);
  }
  if (parsed.value !== null && /^[.#:[>&]/u.test(parsed.value)) {
    return unsupported(`${parsed.kind} selector predicates are not wired to a Rust style runtime`);
  }
  if (relationship.state === undefined) {
    return unsupported(`${parsed.kind} relationship state evidence is unavailable`);
  }
  const stateName = parsed.value ?? "";
  const state = Object.hasOwn(relationship.state, stateName)
    ? relationship.state[stateName]
    : relationship.state[stateValueKey(stateName)];
  return state ? active() : inactive(`${parsed.kind} state is inactive`);
}

function evaluateAttribute(
  parsed: ParsedStyleVariant,
  attributes: StyleVariantAttributes | undefined,
  kind: "aria" | "data",
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (kind === "aria") return unsupported("ARIA predicates are not wired to a Rust style runtime");
  if (attributes === undefined) return unsupported(`${kind} attribute evidence is unavailable`);
  if (parsed.value === "*" || parsed.value === null || !parsed.value.includes("=")) {
    return unsupported("data presence predicates require data-[key=value]");
  }
  const [name, expected] = splitAttributePredicate(parsed.value ?? "");
  if (name === null) {
    return evaluateAttributeValue(attributes, parsed.value ?? "", null, kind, active, inactive);
  }
  return evaluateAttributeValue(attributes, name, expected, kind, active, inactive);
}

function evaluateAttributeValue(
  attributes: StyleVariantAttributes | undefined,
  name: string,
  expected: string | null,
  kind: "aria" | "data",
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (attributes === undefined) return inactive("attribute is absent");
  const value = attributes[name];
  if (value === undefined) return inactive("attribute is absent");
  return expected === null
    ? kind === "data" || value === true || value === "true"
      ? active()
      : inactive("attribute is false")
    : String(value) === expected
      ? active()
      : inactive("attribute value does not match");
}
