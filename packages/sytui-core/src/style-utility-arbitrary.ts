import { splitStyleUtilityToken } from "./style-variants.ts";
import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import {
  applySupported,
  unsupportedDiagnostic,
  unsupportedError,
  unsupportedImportantDiagnostic,
} from "./style-utility-arbitrary-application.ts";
import { parseArbitraryUtility, stripImportantMarker } from "./style-utility-arbitrary-parser.ts";
import { validateUtilityToken } from "./style-validation.ts";
import {
  type ArbitraryUtilityClassification,
  type ArbitraryUtilityDiagnostic,
  isSupportedProperty,
} from "./style-utility-arbitrary-types.ts";
import { parseTailwindColorUtilityValue } from "./tailwind-colors.ts";

export {
  ARBITRARY_STYLE_PROPERTIES,
  ARBITRARY_UNSUPPORTED_PROPERTY_CODE,
  ARBITRARY_VALUE_HINTS,
  MAX_ARBITRARY_UTILITY_BYTES,
} from "./style-utility-arbitrary-types.ts";
export type {
  ArbitraryStyleProperty,
  ArbitraryUtilityClassification,
  ArbitraryUtilityDiagnostic,
  ArbitraryValueHint,
  ParsedArbitraryUtility,
} from "./style-utility-arbitrary-types.ts";

/** Parse one Tailwind-style arbitrary value or arbitrary property. */
export { parseArbitraryUtility };

/** Return a stable classification without evaluating variants or CSS values. */
export function classifyArbitraryUtility(token: string): ArbitraryUtilityClassification | null {
  const parsed = parseArbitraryUtility(token);
  if (parsed === null) return null;
  if (parsed.important || parsed.customProperty || !isSupportedProperty(parsed.property)) {
    return Object.freeze({
      kind: "unsupported" as const,
      parsed,
      diagnostic: unsupportedDiagnostic(parsed),
    });
  }
  return Object.freeze({ kind: "supported" as const, parsed });
}

/** Apply only arbitrary values representable by the retained StyleIR fields. */
export function applyArbitraryUtility(
  target: MutableStyle,
  token: string,
  _theme?: ResolvedTheme,
): boolean {
  rejectImportantTextColor(token);
  if (parseTailwindTextColor(token) !== null) return false;
  const classification = classifyArbitraryUtility(token);
  if (classification === null) return false;
  if (classification.kind === "unsupported") {
    throw unsupportedError(classification.diagnostic);
  }
  if (classification.kind !== "supported") return false;
  applySupported(target, classification.parsed);
  return true;
}

/** Validate one arbitrary utility before a state/variant predicate can skip it. */
export function validateArbitraryUtility(token: string, _theme?: ResolvedTheme): boolean {
  rejectImportantTextColor(token);
  if (parseTailwindTextColor(token) !== null) return false;
  const classification = classifyArbitraryUtility(token);
  if (classification === null) return false;
  if (classification.kind === "unsupported") {
    throw unsupportedError(classification.diagnostic);
  }
  return true;
}

function rejectImportantTextColor(token: string): void {
  validateUtilityToken(token);
  if (!token.includes("!")) return;
  const marker = stripImportantMarker(token);
  if (!marker.important || parseTailwindTextColor(marker.source) === null) return;
  throw unsupportedError(unsupportedImportantDiagnostic("color", token));
}

function parseTailwindTextColor(token: string) {
  const body = splitStyleUtilityToken(token).utility;
  return body.startsWith("text-")
    ? parseTailwindColorUtilityValue(body.slice("text-".length))
    : null;
}

/** Parse an arbitrary utility without applying or evaluating its value. */
export const resolveArbitraryUtility = parseArbitraryUtility;

/** Expose the stable unsupported-property record without throwing. */
export function diagnoseArbitraryUtility(token: string): ArbitraryUtilityDiagnostic | null {
  const classification = classifyArbitraryUtility(token);
  return classification?.kind === "unsupported" ? classification.diagnostic : null;
}
