import { tokenizeCss } from "../spec/index.ts";

import { invalid, limit, validateUtilityToken } from "./style-validation.ts";
import {
  DEFAULT_STYLE_BREAKPOINTS,
  DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
  PSEUDO_VARIANTS,
  SIMPLE_VARIANT_KINDS,
  STATE_VARIANTS,
  UNSUPPORTED_VARIANT_NAMES,
} from "./style-variant-tables.ts";
import { invalidVariant, variant } from "./style-variant-primitives.ts";
import type {
  ParsedStyleUtility,
  ParsedStyleVariant,
  SplitStyleUtility,
  StyleVariantParseOptions,
} from "./style-variants.ts";

/** Maximum number of prefixes accepted on one utility. */
export const MAX_STYLE_VARIANTS = 16;
/** Maximum source length retained for one arbitrary selector/condition. */
export const MAX_STYLE_ARBITRARY_VARIANT_LENGTH = 128;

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

export function parseStyleVariantArray(prefixes: readonly string[]): ParsedStyleUtility {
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

/** Resolve a parsed responsive or container breakpoint for cascade ordering. */
export function breakpointValue(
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
