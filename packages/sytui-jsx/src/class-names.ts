import { UIStyleInputError, type ComposedClassName } from "./types.ts";

/** Maximum number of utility tokens one composition may admit. */
export const MAX_CLASS_NAME_TOKENS = 256;
/** Maximum UTF-16 units retained by one composed class list. */
export const MAX_CLASS_NAME_LENGTH = 16_384;
const MAX_CLASS_NAME_DEPTH = 32;

/**
 * A conditional class value accepted by {@link cx}. Strings intentionally
 * remain open here because theme utility aliases are runtime-defined; the
 * canonical style compiler validates every token when the element is built.
 */
export type ClassNameValue = string | false | null | undefined | readonly ClassNameValue[];

type ClassNameWhitespace =
  | " "
  | "\t"
  | "\n"
  | "\r"
  | "\v"
  | "\f"
  | "\u00a0"
  | "\u1680"
  | "\u2000"
  | "\u2001"
  | "\u2002"
  | "\u2003"
  | "\u2004"
  | "\u2005"
  | "\u2006"
  | "\u2007"
  | "\u2008"
  | "\u2009"
  | "\u200a"
  | "\u2028"
  | "\u2029"
  | "\u202f"
  | "\u205f"
  | "\u3000"
  | "\ufeff";

type TrimClassName<Value extends string> = Value extends `${ClassNameWhitespace}${infer Rest}`
  ? TrimClassName<Rest>
  : Value extends `${infer Rest}${ClassNameWhitespace}`
    ? TrimClassName<Rest>
    : Value;

type NonEmptyClassNameLiteral<Value extends string> = string extends Value
  ? never
  : Value extends unknown
    ? TrimClassName<Value> extends ""
      ? never
      : Value
    : never;

/**
 * Compose Tailwind-like utility text without introducing a second style
 * engine. Falsy branches and nested arrays are ignored, whitespace is
 * normalized, and the same bounded compiler boundary is used at render time.
 */
export function cx<First extends string>(
  first: First & NonEmptyClassNameLiteral<First>,
  ...values: readonly ClassNameValue[]
): ComposedClassName;
export function cx(...values: readonly ClassNameValue[]): ComposedClassName | undefined;
export function cx(...values: readonly ClassNameValue[]): unknown {
  const tokens: string[] = [];
  for (const value of values) appendClassNameValue(value, tokens, 0);
  if (tokens.length === 0) return undefined;
  const result = tokens.join(" ");
  if (result.length > MAX_CLASS_NAME_LENGTH) {
    throw new UIStyleInputError({
      code: "style-invalid-value",
      path: "className",
      expected: `at most ${MAX_CLASS_NAME_LENGTH} characters`,
      received: String(result.length),
      remedy: "split the surface into smaller styled elements and retry",
    });
  }
  return result;
}

export function classNameSource(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new UIStyleInputError({
      code: "style-invalid-value",
      path: "className",
      expected: "a complete utility class-list string",
      received: typeof value,
      remedy: "pass one complete utility class-list string and retry",
    });
  }
  return value.length === 0 ? null : value;
}

export function rustClassNameSource(value: string | null, style?: unknown): string | null {
  if (value === null || value.split(/\s+/u).some((token) => !rustClassTokenSupported(token))) {
    return null;
  }
  if (style !== null && typeof style === "object" && !Array.isArray(style)) {
    const keys = Object.keys(style);
    if (keys.some((key) => ["conditions", "recipe", "utilities", "variant"].includes(key))) {
      return null;
    }
  }
  return value;
}

function rustClassTokenSupported(token: string): boolean {
  const prefixEnd = token.indexOf(":");
  if (prefixEnd < 0) return true;
  return (
    token.slice(0, prefixEnd) === "mono" &&
    prefixEnd + 1 < token.length &&
    token.indexOf(":", prefixEnd + 1) < 0
  );
}

export function submittedClassName(
  runtime: "rust" | "typescript",
  value: string | null,
  style?: unknown,
): string | null {
  return runtime === "rust" ? rustClassNameSource(value, style) : null;
}

function appendClassNameValue(value: unknown, tokens: string[], depth: number): void {
  if (value === undefined || value === null || value === false) return;
  if (depth > MAX_CLASS_NAME_DEPTH) {
    throw new UIStyleInputError({
      code: "style-invalid-value",
      path: "className",
      expected: `nested class values no deeper than ${MAX_CLASS_NAME_DEPTH}`,
      received: "nested array",
      remedy: "flatten the class value array and retry",
    });
  }
  if (Array.isArray(value)) {
    for (const item of value) appendClassNameValue(item, tokens, depth + 1);
    return;
  }
  if (typeof value !== "string") {
    throw new UIStyleInputError({
      code: "style-invalid-value",
      path: "className",
      expected: "utility text, a conditional value, or an array",
      received: typeof value,
      remedy: "pass utility strings or falsy conditional branches and retry",
    });
  }
  for (const token of value.split(/\s+/u)) {
    if (token.length === 0) continue;
    tokens.push(token);
    if (tokens.length > MAX_CLASS_NAME_TOKENS) {
      throw new UIStyleInputError({
        code: "style-invalid-value",
        path: "className",
        expected: `at most ${MAX_CLASS_NAME_TOKENS} utility tokens`,
        received: String(tokens.length),
        remedy: "split the surface into smaller styled elements and retry",
      });
    }
  }
}
