import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { StyleInputError, invalid, limit } from "./style-validation.ts";
import { boundedUtilityNumber } from "./style-utility-values.ts";

/** Tailwind tokens whose semantics require a document or media renderer. */
const STATIC_UTILITIES = new Map<string, TableReplacedFamily>([
  ["border-collapse", "table"],
  ["border-separate", "table"],
  ["box-border", "box"],
  ["box-content", "box"],
  ["box-decoration-clone", "box"],
  ["box-decoration-slice", "box"],
  ["contents", "box"],
  ["caption-bottom", "table"],
  ["caption-top", "table"],
  ["collapse", "table"],
  ["contain-content", "contain"],
  ["contain-inline-size", "contain"],
  ["contain-layout", "contain"],
  ["contain-none", "contain"],
  ["contain-paint", "contain"],
  ["contain-size", "contain"],
  ["contain-strict", "contain"],
  ["contain-style", "contain"],
  ["break-after-all", "columns"],
  ["break-after-avoid", "columns"],
  ["break-after-avoid-page", "columns"],
  ["break-after-auto", "columns"],
  ["break-after-column", "columns"],
  ["break-after-left", "columns"],
  ["break-after-page", "columns"],
  ["break-after-right", "columns"],
  ["break-before-all", "columns"],
  ["break-before-avoid", "columns"],
  ["break-before-avoid-page", "columns"],
  ["break-before-auto", "columns"],
  ["break-before-column", "columns"],
  ["break-before-left", "columns"],
  ["break-before-page", "columns"],
  ["break-before-right", "columns"],
  ["break-inside-avoid", "columns"],
  ["break-inside-avoid-column", "columns"],
  ["break-inside-avoid-page", "columns"],
  ["break-inside-auto", "columns"],
  ["inline-table", "table"],
  ["list-decimal", "list"],
  ["list-disc", "list"],
  ["list-image-none", "list"],
  ["list-inside", "list"],
  ["list-item", "list"],
  ["list-none", "list"],
  ["list-outside", "list"],
  ["object-bottom", "replaced"],
  ["object-center", "replaced"],
  ["object-contain", "replaced"],
  ["object-cover", "replaced"],
  ["object-fill", "replaced"],
  ["object-left", "replaced"],
  ["object-left-bottom", "replaced"],
  ["object-left-top", "replaced"],
  ["object-none", "replaced"],
  ["object-right", "replaced"],
  ["object-right-bottom", "replaced"],
  ["object-right-top", "replaced"],
  ["object-scale-down", "replaced"],
  ["object-top", "replaced"],
  ["table", "table"],
  ["table-auto", "table"],
  ["table-caption", "table"],
  ["table-cell", "table"],
  ["table-column", "table"],
  ["table-column-group", "table"],
  ["table-fixed", "table"],
  ["table-footer-group", "table"],
  ["table-header-group", "table"],
  ["table-row", "table"],
  ["table-row-group", "table"],
]);

const FUNCTIONAL_PREFIXES = [
  "border-spacing-x",
  "border-spacing-y",
  "border-spacing",
  "caption-side",
  "columns",
  "contain",
  "list-image",
  "list",
  "object",
  "table-layout",
] as const;

const COLUMN_WIDTHS = new Set([
  "3xs",
  "2xs",
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
]);

const OBJECT_VALUES = new Set([
  "bottom",
  "center",
  "contain",
  "cover",
  "fill",
  "left",
  "left-bottom",
  "left-top",
  "none",
  "right",
  "right-bottom",
  "right-top",
  "scale-down",
  "top",
]);

type TableReplacedFamily = "box" | "columns" | "contain" | "list" | "replaced" | "table";

interface MatchedUtility {
  readonly family: TableReplacedFamily;
  readonly prefix: string | null;
  readonly suffix: string | null;
}

/**
 * Validate one table/list/box/column/replaced-content utility body.
 *
 * These namespaces are admitted so callers receive the same explicit
 * unsupported-property diagnostic on cell and rich routes. They must not be
 * silently dropped: none has a current StyleIR or PaintIR representation.
 */
export function validateTableReplacedUtility(utility: string, _theme: ResolvedTheme): boolean {
  const match = matchUtility(utility);
  if (match === null) return false;
  if (match.suffix !== null) validateSuffix(match.prefix ?? "", match.suffix, utility);
  unsupported(match.family, utility);
}

/** Reject browser/document-only semantics without mutating the cell style. */
export function applyTableReplacedUtility(_target: MutableStyle, utility: string): boolean {
  const match = matchUtility(utility);
  if (match === null) return false;
  if (match.suffix !== null) validateSuffix(match.prefix ?? "", match.suffix, utility);
  unsupported(match.family, utility);
}

function matchUtility(utility: string): MatchedUtility | null {
  const family = STATIC_UTILITIES.get(utility);
  if (family !== undefined) return { family, prefix: null, suffix: null };

  for (const prefix of FUNCTIONAL_PREFIXES) {
    const marker = `${prefix}-`;
    if (!utility.startsWith(marker)) continue;
    return {
      family:
        prefix === "columns"
          ? "columns"
          : prefix === "contain"
            ? "contain"
            : prefix === "object"
              ? "replaced"
              : prefix === "list" || prefix === "list-image"
                ? "list"
                : prefix.startsWith("border-spacing") || prefix === "table-layout"
                  ? "table"
                  : "table",
      prefix,
      suffix: utility.slice(marker.length),
    };
  }
  return null;
}

function validateSuffix(prefix: string, suffix: string, utility: string): void {
  if (suffix.length === 0) invalid(`a non-empty ${prefix} utility value`, utility);
  switch (prefix) {
    case "caption-side":
      validateCaptionSide(suffix, utility);
      return;
    case "columns":
      validateColumns(suffix, utility);
      return;
    case "contain":
      if (!isArbitraryValue(suffix)) invalid("a supported contain utility value", utility);
      return;
    case "table-layout":
      if (suffix !== "auto" && suffix !== "fixed") invalid("auto or fixed table layout", utility);
      return;
    case "object":
      if (!OBJECT_VALUES.has(suffix) && !isArbitraryValue(suffix)) {
        invalid("a supported object-fit or object-position value", utility);
      }
      return;
    case "list":
    case "list-image":
      validateList(suffix, utility);
      return;
    case "border-spacing":
    case "border-spacing-x":
    case "border-spacing-y":
      validateBorderSpacing(suffix, utility);
      return;
    default:
      invalid("a supported table utility value", utility);
  }
}

function validateCaptionSide(suffix: string, utility: string): void {
  if (
    ["top", "bottom", "block-start", "block-end", "inline-start", "inline-end"].includes(suffix)
  ) {
    return;
  }
  invalid("a supported caption side value", utility);
}

function validateColumns(suffix: string, utility: string): void {
  if (/^\d+$/u.test(suffix)) {
    const value = boundedUtilityNumber(suffix, "column count");
    if (value === 0) invalid("a positive column count", utility);
    return;
  }
  if (suffix === "auto" || COLUMN_WIDTHS.has(suffix) || isArbitraryValue(suffix)) return;
  invalid("a supported columns utility value", utility);
}

function validateList(suffix: string, utility: string): void {
  if (suffix === "disc" || suffix === "decimal" || suffix === "none" || isArbitraryValue(suffix)) {
    return;
  }
  invalid("a supported list marker or image value", utility);
}

function validateBorderSpacing(suffix: string, utility: string): void {
  if (/^\d+$/u.test(suffix)) {
    boundedUtilityNumber(suffix, "border spacing");
    return;
  }
  if (/^\d+\.\d+$/u.test(suffix)) {
    const value = Number(suffix);
    if (!Number.isFinite(value) || value > 32_768) {
      if (value > 32_768) limit("border spacing", value);
      invalid("a bounded border spacing value", utility);
    }
    return;
  }
  if (suffix === "px" || isArbitraryValue(suffix)) return;
  invalid("a bounded border spacing value", utility);
}

function isArbitraryValue(value: string): boolean {
  const isBracket = value.startsWith("[") && value.endsWith("]");
  const isVariable = value.startsWith("(") && value.endsWith(")");
  if (!isBracket && !isVariable) return false;
  const payload = value.slice(1, -1);
  if (payload.length === 0 || payload.length > 96) {
    invalid("a non-empty bounded arbitrary utility value", value);
  }
  for (const character of payload) {
    const code = character.charCodeAt(0);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      invalid("an arbitrary utility value without controls", value);
    }
  }
  return true;
}

function unsupported(family: TableReplacedFamily, utility: string): never {
  const label =
    family === "table"
      ? "table layout"
      : family === "list"
        ? "list marker"
        : family === "box"
          ? "box"
          : family === "contain"
            ? "containment"
            : family === "columns"
              ? "multi-column layout"
              : "replaced-content";
  throw new StyleInputError(
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    `a terminal-cell or PaintIR ${label} representation`,
    utility,
    "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
  );
}
