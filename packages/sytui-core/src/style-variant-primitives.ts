import type { ParsedStyleVariant, StyleVariantKind } from "./style-variants.ts";
import { StyleInputError } from "./style-validation.ts";

export function hasVariantValue(
  values: ReadonlySet<string> | readonly string[] | undefined,
  value: string,
): boolean {
  if (values instanceof Set) return values.has(value);
  return Array.isArray(values) ? values.includes(value) : false;
}

export function splitAttributePredicate(value: string): [string | null, string | null] {
  const equals = value.indexOf("=");
  if (equals < 0) return [null, null];
  const name = value.slice(0, equals);
  const expected = value.slice(equals + 1);
  return name.length > 0 && expected.length > 0 ? [name, expected] : [null, null];
}

export function stateValueKey(name: string): string {
  return name.replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
}

export function variant(
  raw: string,
  kind: StyleVariantKind,
  name: string,
  value: string | null,
  selector: string | null = null,
): ParsedStyleVariant {
  return Object.freeze({ raw, kind, name, value, selector });
}

export function invalidVariant(value: string): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "a valid style variant prefix",
    value,
    "repair the variant selector or condition and retry",
  );
}
