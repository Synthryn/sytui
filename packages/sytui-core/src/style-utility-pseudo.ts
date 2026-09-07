import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import {
  invalid,
  unavailable,
  validateIdentifier,
  validateUtilityToken,
} from "./style-validation.ts";

/** The pseudo/content properties in the canonical Tailwind compatibility map. */
export const PSEUDO_UTILITY_PROPERTIES = Object.freeze([
  "after-content",
  "backdrop",
  "before-content",
  "file-selector-button",
  "first-letter",
  "first-line",
  "marker-color",
  "placeholder-color",
  "placeholder-opacity",
  "selection",
] as const);

export type PseudoUtilityProperty = (typeof PSEUDO_UTILITY_PROPERTIES)[number];

export interface ParsedPseudoUtility {
  readonly property: PseudoUtilityProperty;
  readonly value: string | null;
}

/** `content-*` alignment tokens belong to flex/grid, not generated content. */
const CONTENT_ALIGNMENT_UTILITIES = new Set([
  "content-around",
  "content-baseline",
  "content-between",
  "content-center",
  "content-center-safe",
  "content-end",
  "content-end-safe",
  "content-evenly",
  "content-normal",
  "content-start",
  "content-stretch",
]);

const UNSUPPORTED_REASON: Readonly<Record<PseudoUtilityProperty, string>> = Object.freeze({
  "after-content": "browser generated content and counters",
  backdrop: "browser backdrop pseudo-element semantics",
  "before-content": "browser generated content and counters",
  "file-selector-button": "browser file-selector-button pseudo-element semantics",
  "first-letter": "browser first-letter pseudo-element semantics",
  "first-line": "browser first-line pseudo-element semantics",
  "marker-color": "browser list-marker pseudo-element semantics",
  "placeholder-color": "browser placeholder pseudo-element semantics",
  "placeholder-opacity": "browser placeholder pseudo-element semantics",
  selection: "browser selection pseudo-element semantics; native selectable text is retained",
});

/** Parse one pseudo/content utility without applying browser-only behavior. */
export function parsePseudoUtility(utility: string): ParsedPseudoUtility | undefined {
  validateUtilityToken(utility);

  if (utility === "before" || utility === "before-content") {
    return { property: "before-content", value: null };
  }
  if (utility === "after" || utility === "after-content") {
    return { property: "after-content", value: null };
  }
  if (utility === "backdrop") return { property: "backdrop", value: null };
  if (utility === "file" || utility === "file-selector-button") {
    return { property: "file-selector-button", value: null };
  }
  if (utility === "first-letter") return { property: "first-letter", value: null };
  if (utility === "first-line") return { property: "first-line", value: null };
  if (utility === "marker" || utility === "marker-color") {
    return { property: "marker-color", value: null };
  }
  if (utility === "placeholder" || utility === "placeholder-color") {
    return { property: "placeholder-color", value: null };
  }
  if (utility === "placeholder-opacity") {
    return { property: "placeholder-opacity", value: null };
  }
  if (utility === "selection") return { property: "selection", value: null };

  if (utility === "content") return { property: "before-content", value: null };
  if (utility === "content-none") return { property: "before-content", value: "none" };
  if (utility.startsWith("content-") && !CONTENT_ALIGNMENT_UTILITIES.has(utility)) {
    return { property: "before-content", value: utility.slice("content-".length) };
  }

  const beforeContent = utilityValue(utility, "before-content");
  if (beforeContent !== undefined) {
    return { property: "before-content", value: beforeContent };
  }
  const afterContent = utilityValue(utility, "after-content");
  if (afterContent !== undefined) {
    return { property: "after-content", value: afterContent };
  }

  const markerColor = utilityValue(utility, "marker-color") ?? utilityValue(utility, "marker");
  if (markerColor !== undefined) return { property: "marker-color", value: markerColor };

  const placeholderOpacity = utilityValue(utility, "placeholder-opacity");
  if (placeholderOpacity !== undefined) {
    return { property: "placeholder-opacity", value: placeholderOpacity };
  }
  const placeholderColor =
    utilityValue(utility, "placeholder-color") ?? utilityValue(utility, "placeholder");
  if (placeholderColor !== undefined) {
    return { property: "placeholder-color", value: placeholderColor };
  }

  return undefined;
}

/** Validate one [TW-24] pseudo/content utility body. */
export function validatePseudoUtility(utility: string, _theme?: ResolvedTheme): boolean {
  const parsed = parsePseudoUtility(utility);
  if (parsed === undefined) return false;
  validatePseudoValue(parsed);
  unavailable(UNSUPPORTED_REASON[parsed.property]);
}

/** Apply one pseudo/content utility, failing closed instead of emulating the DOM. */
export function applyPseudoUtility(_target: MutableStyle, utility: string): boolean {
  const parsed = parsePseudoUtility(utility);
  if (parsed === undefined) return false;
  validatePseudoValue(parsed);
  unavailable(UNSUPPORTED_REASON[parsed.property]);
}

function utilityValue(utility: string, prefix: string): string | undefined {
  const marker = `${prefix}-`;
  return utility.startsWith(marker) ? utility.slice(marker.length) : undefined;
}

function validatePseudoValue(parsed: ParsedPseudoUtility): void {
  const value = parsed.value;
  if (value === null) return;
  if (value.length === 0) invalid(`a non-empty ${parsed.property} value`, value);

  if (value.startsWith("[")) {
    if (!value.endsWith("]")) invalid("a closed arbitrary pseudo utility value", value);
    if (value.length === 2) invalid("a non-empty arbitrary pseudo utility value", value);
    return;
  }

  if (parsed.property === "placeholder-opacity") {
    if (!/^\d+$/u.test(value)) invalid("a bounded placeholder opacity percentage", value);
    const percentage = Number(value);
    if (!Number.isSafeInteger(percentage) || percentage > 100) {
      invalid("a placeholder opacity percentage from 0 through 100", value);
    }
    return;
  }

  validateIdentifier(value, `${parsed.property} value`);
}
