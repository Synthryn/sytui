import { UIStyleInputError, type ComposedClassName } from "./types.ts";

export const MAX_CLASS_NAME_TOKENS = 256;
export const MAX_CLASS_NAME_LENGTH = 16_384;
const MAX_CLASS_NAME_DEPTH = 32;

// Strings stay open because theme utility aliases are runtime-defined; tokens are validated later.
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

/** Falsy branches and nested arrays are ignored and whitespace is normalized. */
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

/** Separates class lists of rising priority: in `"w-fit px-4 | w-24"` the right side wins. */
export const OVERRIDES = "|";

/** The page colours of the screen under `preflight`, as Tailwind's reset gives `body`. */
export const PAGE_CLASS_NAME = "bg-background text-foreground";
/** The border colour of every HTML tag under `preflight`. */
export const BORDER_CLASS_NAME = "border-border";

/**
 * Joins class lists so that a later one wins over an earlier one wherever both set the same thing,
 * whatever order the stylesheet has them in. `cn("w-fit px-4", "w-24")` is 24 wide and keeps its padding.
 * Which classes set the same thing is read from their compiled CSS, so theme names need no registration.
 */
export function cn(...values: readonly ClassNameValue[]): string {
  const lists = values
    .map((value) => cx(value))
    .filter((list): list is ComposedClassName => list !== undefined);
  return lists.join(` ${OVERRIDES} `);
}
