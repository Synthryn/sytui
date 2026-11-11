import {
  parseStyleUtilityToken,
  styleVariantCascadeOrder,
  styleVariantCascadeValue,
  type ParsedStyleUtility,
  type ParsedStyleVariant,
  type StyleVariantParseOptions,
  type StyleVariantContext,
} from "./style-variants.ts";
import { tailwindPropertyOrder } from "./tailwind-property-order.ts";

export function orderStyleUtilities(
  utilities: readonly string[],
  options: StyleVariantParseOptions = {},
  context: StyleVariantContext = {},
): readonly string[] {
  return utilities
    .map((utility, index) => ({ utility, index, parsed: parseStyleUtilityToken(utility, options) }))
    .toSorted((left, right) => {
      const cascade = compareStyleUtilityCascadeKey(
        styleUtilityCascadeKey(left.parsed, context),
        styleUtilityCascadeKey(right.parsed, context),
      );
      // Property ordering is generated for distinct families only. Equal
      // families retain source order so authored ties (including aliases)
      // cascade like declarations in the source.
      return cascade || left.index - right.index;
    })
    .map(({ utility }) => utility);
}

export function styleUtilityCascadeKey(
  parsed: ParsedStyleUtility,
  context: StyleVariantContext = {},
): string {
  const body = parsed.utility;
  if (isAdditiveEmphasis(parsed)) return "200";
  if (body === "disabled") return "220";
  const sourceOrder = tailwindPropertyOrder(body);
  const family = sourceOrder === undefined ? "9999" : String(sourceOrder).padStart(4, "0");
  return `${family}:${variantCascadeRank(parsed.variants, context)}`;
}

export function compareStyleUtilityCascadeKey(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

const ADDITIVE_EMPHASIS_UTILITIES = new Set([
  "bold",
  "dim",
  "inverse",
  "italic",
  "not-italic",
  "underline",
  "font-sans",
  "font-mono",
  "font-thin",
  "font-extralight",
  "font-light",
  "font-normal",
  "font-medium",
  "font-semibold",
  "font-bold",
  "font-extrabold",
  "font-black",
]);

function isAdditiveEmphasis(parsed: ParsedStyleUtility): boolean {
  return ADDITIVE_EMPHASIS_UTILITIES.has(parsed.utility);
}

function variantCascadeRank(
  variants: readonly ParsedStyleVariant[],
  context: StyleVariantContext,
): string {
  if (variants.length === 0) return "0000";
  return variants.map((variant) => variantCascadeKey(variant, context)).join(".");
}

function variantCascadeKey(parsed: ParsedStyleVariant, context: StyleVariantContext): string {
  const order = styleVariantCascadeOrder(parsed);
  const value = styleVariantCascadeValue(parsed, context);
  if (value === null) return String(order).padStart(4, "0");
  const threshold = Math.max(0, Math.min(65_536, Math.round(value)));
  const descending =
    (parsed.kind === "responsive" && parsed.name.startsWith("max:")) ||
    (parsed.kind === "container" && parsed.name.startsWith("max:"));
  const resolved = descending ? 65_536 - threshold : threshold;
  return `${String(order).padStart(4, "0")}:${String(resolved).padStart(5, "0")}`;
}
