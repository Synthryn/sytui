import {
  parseStyleUtilityToken,
  type ParsedStyleUtility,
  type StyleVariantParseOptions,
} from "./style-variants.ts";
import { tailwindPropertyOrder } from "./tailwind-property-order.ts";

export function orderStyleUtilities(
  utilities: readonly string[],
  options: StyleVariantParseOptions = {},
): readonly string[] {
  return utilities
    .map((utility, index) => ({ utility, index, parsed: parseStyleUtilityToken(utility, options) }))
    .toSorted((left, right) => {
      if (isAdditiveEmphasis(left.parsed) && isAdditiveEmphasis(right.parsed)) {
        return left.index - right.index;
      }
      return compareStyleUtilityCascadeKey(
        styleUtilityCascadeKey(left.parsed),
        styleUtilityCascadeKey(right.parsed),
      );
    })
    .map(({ utility }) => utility);
}

export function styleUtilityCascadeKey(parsed: ParsedStyleUtility): string {
  const body = parsed.utility;
  if (isAdditiveEmphasis(parsed)) return `200:${body}`;
  if (body === "disabled") return `220:${body}`;
  const sourceOrder = tailwindPropertyOrder(body);
  const family = sourceOrder === undefined ? "9999" : String(sourceOrder).padStart(4, "0");
  return `${family}:${variantCascadeRank(parsed.variants)}:${body}:${parsed.canonical}`;
}

export function compareStyleUtilityCascadeKey(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isAdditiveEmphasis(parsed: ParsedStyleUtility): boolean {
  return ["bold", "dim", "inverse", "italic", "underline"].includes(parsed.utility);
}

function variantCascadeRank(variants: readonly { readonly kind: string }[]): string {
  let rank = 0;
  for (const variant of variants) {
    rank += variant.kind === "capability" ? 2 : variant.kind === "state" ? 1 : 3;
  }
  return String(rank).padStart(2, "0");
}
