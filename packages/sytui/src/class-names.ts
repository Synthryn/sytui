import { cx as composeClassName } from "./jsx/index.ts";
import type * as PublicTypes from "./public-types.ts";

type SytuiClassNameWhitespace =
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

type TrimSytuiClassName<Value extends string> =
  Value extends `${SytuiClassNameWhitespace}${infer Rest}`
    ? TrimSytuiClassName<Rest>
    : Value extends `${infer Rest}${SytuiClassNameWhitespace}`
      ? TrimSytuiClassName<Rest>
      : Value;

type NonEmptyClassNameLiteral<Value extends string> = string extends Value
  ? never
  : Value extends unknown
    ? TrimSytuiClassName<Value> extends ""
      ? never
      : Value
    : never;

/** Joins class values. A non-blank first literal makes the result non-optional. */
export function cx<First extends string>(
  first: First & NonEmptyClassNameLiteral<First>,
  ...values: readonly PublicTypes.SytuiClassNameValue[]
): PublicTypes.SytuiComposedClassName;
export function cx(
  ...values: readonly PublicTypes.SytuiClassNameValue[]
): PublicTypes.SytuiComposedClassName | undefined;
export function cx(
  ...values: readonly PublicTypes.SytuiClassNameValue[]
): PublicTypes.SytuiComposedClassName | undefined {
  return composeClassName(...values);
}
