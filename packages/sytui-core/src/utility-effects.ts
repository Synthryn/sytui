import type { StyleShadow } from "@sytui/spec";
import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { boundedOpacityPercent } from "./style-rich.ts";
import {
  StyleInputError,
  invalid,
  isSupportedTerminalColor,
  limit,
  unsafe,
} from "./style-validation.ts";
import { boundedUtilityNumber, utilityValue } from "./style-utility-values.ts";

/** Keep effect source values small enough to remain useful diagnostic input. */
export const MAX_EFFECT_ARBITRARY_VALUE = 128;

/** The canonical diagnostic for effects that have no terminal or PaintIR route. */
export const EFFECTS_UNSUPPORTED_PROPERTY_CODE = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;

const MAX_EFFECT_VALUE = 32_768;

const BLEND_MODES = new Set([
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "plus-darker",
  "plus-lighter",
]);

const FILTER_FAMILIES = [
  "blur",
  "brightness",
  "contrast",
  "drop-shadow",
  "grayscale",
  "hue-rotate",
  "invert",
  "saturate",
  "sepia",
] as const;

const BACKDROP_FAMILIES = [...FILTER_FAMILIES, "opacity"] as const;

const STATIC_MASK_UTILITIES = new Set([
  "mask-add",
  "mask-alpha",
  "mask-auto",
  "mask-bottom-left",
  "mask-bottom-right",
  "mask-bottom",
  "mask-center",
  "mask-circle",
  "mask-clip-border",
  "mask-clip-content",
  "mask-clip-fill",
  "mask-clip-padding",
  "mask-clip-stroke",
  "mask-clip-view",
  "mask-contain",
  "mask-cover",
  "mask-ellipse",
  "mask-exclude",
  "mask-intersect",
  "mask-left",
  "mask-luminance",
  "mask-match",
  "mask-no-clip",
  "mask-no-repeat",
  "mask-none",
  "mask-origin-border",
  "mask-origin-content",
  "mask-origin-fill",
  "mask-origin-padding",
  "mask-origin-stroke",
  "mask-origin-view",
  "mask-radial-at-bottom-left",
  "mask-radial-at-bottom-right",
  "mask-radial-at-bottom",
  "mask-radial-at-center",
  "mask-radial-at-left",
  "mask-radial-at-right",
  "mask-radial-at-top-left",
  "mask-radial-at-top-right",
  "mask-radial-at-top",
  "mask-radial-closest-corner",
  "mask-radial-closest-side",
  "mask-radial-farthest-corner",
  "mask-radial-farthest-side",
  "mask-repeat-round",
  "mask-repeat-space",
  "mask-repeat-x",
  "mask-repeat-y",
  "mask-repeat",
  "mask-right",
  "mask-subtract",
  "mask-top-left",
  "mask-top-right",
  "mask-top",
  "mask-type-alpha",
  "mask-type-luminance",
]);

/**
 * Elevation presets in logical pixels. Terminal canvases are usually dark, so
 * the shadows are denser than their web counterparts to stay visible.
 */
const SHADOW_PRESET_VALUES: Readonly<Record<string, StyleShadow>> = Object.freeze({
  "shadow-2xs": shadowPreset(1, 0, "#0000004d"),
  "shadow-xs": shadowPreset(1, 2, "#00000059"),
  "shadow-sm": shadowPreset(1, 3, "#00000066"),
  shadow: shadowPreset(2, 6, "#00000073"),
  "shadow-md": shadowPreset(4, 8, "#00000073"),
  "shadow-lg": shadowPreset(8, 16, "#00000080"),
  "shadow-xl": shadowPreset(12, 24, "#0000008c"),
  "shadow-2xl": shadowPreset(20, 40, "#00000099"),
  // Tailwind's inset 0 2px 4px, denser like the outer presets.
  "shadow-inner": Object.freeze({ ...shadowPreset(2, 4, "#00000066"), inset: true }),
});

const SHADOW_PRESETS = new Set(Object.keys(SHADOW_PRESET_VALUES).filter((key) => key !== "shadow"));

function shadowPreset(offsetY: number, blurRadius: number, color: string): StyleShadow {
  return Object.freeze({
    offset: Object.freeze({ x: 0, y: offsetY }),
    blurRadius,
    spread: 0,
    color,
  });
}

function shadowPresetValue(utility: string): StyleShadow | null | undefined {
  if (utility === "shadow-none") return null;
  return SHADOW_PRESET_VALUES[utility];
}

export type EffectsUnsupportedFamily =
  | "blend"
  | "filter"
  | "backdrop-filter"
  | "text-shadow"
  | "inset-shadow"
  | "box-shadow"
  | "mask";

export interface EffectsUtilityDiagnostic {
  readonly code: typeof EFFECTS_UNSUPPORTED_PROPERTY_CODE;
  readonly family: EffectsUnsupportedFamily;
  readonly utility: string;
  readonly reason: string;
  readonly remedy: string;
}

/** Return the stable unsupported-property record without mutating a style. */
export function effectsUtilityDiagnostic(utility: string): EffectsUtilityDiagnostic {
  const family = unsupportedFamily(utility);
  if (family === null) invalid("a recognized unsupported effects utility", utility);
  return Object.freeze({
    code: EFFECTS_UNSUPPORTED_PROPERTY_CODE,
    family,
    utility,
    reason: "The effect has no safe terminal or PaintIR representation.",
    remedy:
      "Replace the effect with a supported terminal utility or handle the diagnostic explicitly.",
  });
}

/** Validate one effects-family utility before state predicates can skip it. */
export function validateEffectsUtility(utility: string, theme: ResolvedTheme): boolean {
  if (utilityValue(utility, "opacity") !== undefined) {
    validateOpacityUtility(utilityValue(utility, "opacity") ?? "");
    return true;
  }

  if (utility === "shadow" || utility.startsWith("shadow-")) {
    if (shadowPresetValue(utility) !== undefined) return true;
    rejectShadowUtility(utility, theme);
  }

  if (utility.startsWith("text-shadow")) {
    validateUnsupportedValue(utility, "text-shadow");
    throw unsupportedEffects("text-shadow", utility);
  }
  if (utility.startsWith("inset-shadow")) {
    validateUnsupportedValue(utility, "inset-shadow");
    throw unsupportedEffects("inset-shadow", utility);
  }

  if (isBlendUtility(utility)) {
    validateBlendUtility(utility);
    throw unsupportedEffects("blend", utility);
  }
  if (isFilterUtility(utility)) {
    validateFilterUtility(utility);
    throw unsupportedEffects("filter", utility);
  }
  if (isBackdropUtility(utility)) {
    validateBackdropUtility(utility);
    throw unsupportedEffects("backdrop-filter", utility);
  }
  if (STATIC_MASK_UTILITIES.has(utility)) throw unsupportedEffects("mask", utility);
  return false;
}

/** Apply the effects which have an existing rich paint representation. */
export function applyEffectsUtility(
  target: MutableStyle,
  utility: string,
  theme?: ResolvedTheme,
): boolean {
  const opacity = utilityValue(utility, "opacity");
  if (opacity !== undefined) {
    target.paint.opacity = parseOpacityUtility(opacity);
    return true;
  }

  if (utility === "shadow" || utility.startsWith("shadow-")) {
    const preset = shadowPresetValue(utility);
    if (preset !== undefined) {
      target.paint.shadow = preset;
      return true;
    }
    rejectShadowUtility(utility, theme);
  }

  const family = unsupportedFamily(utility);
  if (family !== null) throw unsupportedEffects(family, utility);
  return false;
}

function rejectShadowUtility(utility: string, theme?: ResolvedTheme): never {
  if (utility !== "shadow") validateShadowSuffix(utility.slice("shadow-".length), theme);
  throw unsupportedEffects("box-shadow", utility);
}

function unsupportedEffects(family: EffectsUnsupportedFamily, utility: string): StyleInputError {
  const diagnostic = effectsUtilityDiagnostic(utility);
  return new StyleInputError(
    EFFECTS_UNSUPPORTED_PROPERTY_CODE,
    `a typed StyleIR ${family} property`,
    `${family}: ${utility}; ${diagnostic.reason}`,
    diagnostic.remedy,
  );
}

function validateOpacityUtility(value: string): void {
  if (/^\d+$/u.test(value)) {
    boundedOpacityPercent(value);
    return;
  }
  if (value.startsWith("[")) {
    parseOpacityUtility(value);
    return;
  }
  invalid("a bounded opacity percentage or arbitrary alpha", value);
}

function parseOpacityUtility(value: string): number {
  if (/^\d+$/u.test(value)) return boundedOpacityPercent(value);
  if (!value.startsWith("[") || !value.endsWith("]")) {
    invalid("a bounded opacity percentage or arbitrary alpha", value);
  }
  const raw = boundedRawValue(value.slice(1, -1), "opacity");
  const percent = raw.endsWith("%");
  const numberText = percent ? raw.slice(0, -1) : raw;
  if (!/^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/u.test(numberText)) {
    invalid("a numeric opacity arbitrary value", raw);
  }
  const number = Number(numberText);
  const normalized = percent ? number / 100 : number;
  if (!Number.isFinite(normalized) || normalized < 0 || normalized > 1) {
    invalid("an opacity arbitrary value from 0 through 1", raw);
  }
  return normalized;
}

function validateShadowSuffix(suffix: string, theme?: ResolvedTheme): void {
  if (
    suffix === "none" ||
    suffix === "initial" ||
    suffix === "inherit" ||
    suffix === "inner" ||
    suffix === "outline" ||
    SHADOW_PRESETS.has(`shadow-${suffix}`)
  ) {
    return;
  }
  if (suffix.startsWith("[")) {
    validateShadowArbitrary(suffix);
    return;
  }
  if (isSupportedTerminalColor(suffix) || Object.hasOwn(theme?.tokens ?? {}, suffix)) return;
  if (suffix.startsWith("(")) {
    validateUnsupportedValue(`shadow-${suffix}`, "shadow");
    return;
  }
  invalid("a canonical shadow preset or terminal color", suffix);
}

function validateShadowArbitrary(suffix: string): void {
  if (!suffix.startsWith("[") || !suffix.endsWith("]")) {
    invalid("a bounded arbitrary shadow value", suffix);
  }
  const raw = boundedRawValue(suffix.slice(1, -1), "shadow").replaceAll("_", " ");
  const parts = raw.split(/\s+/u).filter((part) => part !== "");
  if (parts.length < 2 || parts.length > 5) invalid("a bounded shadow tuple", raw);
  const hasColor = parts.length > 2 && !isShadowLength(parts[parts.length - 1] ?? "");
  const lengths = hasColor ? parts.slice(0, -1) : parts;
  if (lengths.length < 2 || lengths.length > 4 || lengths.some((part) => !isShadowLength(part))) {
    invalid("shadow offsets and radii in cells or px", raw);
  }
  const values = lengths.map(parseShadowLength);
  if (values[3] !== undefined && values[3] < 0) {
    invalid("a non-negative shadow spread", String(values[3]));
  }
  const color = hasColor ? parts.at(-1) : "black";
  if (color === undefined || !isSupportedTerminalColor(color)) {
    invalid("a terminal shadow color", color ?? "missing");
  }
}

function isShadowLength(value: string): boolean {
  return /^-?\d+(?:px|c)?$/u.test(value);
}

function parseShadowLength(value: string): number {
  const number = Number(value.replace(/(?:px|c)$/u, ""));
  if (!Number.isSafeInteger(number) || Math.abs(number) > MAX_EFFECT_VALUE) {
    unsafe("shadow length", number);
  }
  return number;
}

function isBlendUtility(utility: string): boolean {
  return utility.startsWith("mix-blend-");
}

function validateBlendUtility(utility: string): void {
  const value = utility.slice("mix-blend-".length);
  if (value.startsWith("[")) {
    validateUnsupportedValue(utility, "blend");
    return;
  }
  if (!BLEND_MODES.has(value)) invalid("a canonical blend mode", value);
}

function isFilterUtility(utility: string): boolean {
  return (
    utility === "filter" ||
    utility === "filter-none" ||
    utility.startsWith("filter-[") ||
    FILTER_FAMILIES.some((family) => utility === family || utility.startsWith(`${family}-`))
  );
}

function validateFilterUtility(utility: string): void {
  if (utility === "filter" || utility === "filter-none") return;
  if (utility.startsWith("filter-[")) {
    validateUnsupportedValue(utility, "filter");
    return;
  }
  const family = FILTER_FAMILIES.find(
    (candidate) => utility === candidate || utility.startsWith(`${candidate}-`),
  );
  if (family === undefined) return;
  if (utility === family) return;
  validateEffectValue(utility.slice(family.length + 1), utility, family);
}

function isBackdropUtility(utility: string): boolean {
  return (
    utility === "backdrop-filter" ||
    utility === "backdrop-filter-none" ||
    BACKDROP_FAMILIES.some(
      (family) => utility === `backdrop-${family}` || utility.startsWith(`backdrop-${family}-`),
    )
  );
}

function validateBackdropUtility(utility: string): void {
  if (utility === "backdrop-filter" || utility === "backdrop-filter-none") return;
  const prefix = BACKDROP_FAMILIES.find(
    (family) => utility === `backdrop-${family}` || utility.startsWith(`backdrop-${family}-`),
  );
  if (prefix === undefined) return;
  if (utility === `backdrop-${prefix}`) return;
  validateEffectValue(utility.slice(prefix.length + "backdrop-".length + 1), utility, prefix);
}

function validateEffectValue(value: string, utility: string, family: string): void {
  if (value === "none") return;
  if (value.startsWith("[")) {
    validateUnsupportedValue(utility, family);
    return;
  }
  if (value.length === 0 || value.length > MAX_EFFECT_ARBITRARY_VALUE) {
    invalid(`a bounded ${family} utility value`, value);
  }
  if (/^\d+$/u.test(value)) boundedUtilityNumber(value, `${family} value`);
}

function validateUnsupportedValue(utility: string, family: string): void {
  const open = utility.indexOf("[");
  if (open < 0) return;
  if (!utility.endsWith("]")) invalid(`a closed ${family} arbitrary value`, utility);
  boundedRawValue(utility.slice(open + 1, -1), family);
}

function boundedRawValue(value: string, family: string): string {
  if (value.length === 0) invalid(`a non-empty ${family} arbitrary value`, value);
  if (value.length > MAX_EFFECT_ARBITRARY_VALUE) limit(`${family} arbitrary value`, value.length);
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      invalid(`a ${family} arbitrary value without controls`, value);
    }
  }
  return value;
}

function unsupportedFamily(utility: string): EffectsUnsupportedFamily | null {
  if (utility === "shadow" || utility.startsWith("shadow-")) return "box-shadow";
  if (utility.startsWith("mix-blend-")) return "blend";
  if (utility.startsWith("text-shadow") || utility.startsWith("text-shadow-")) {
    return "text-shadow";
  }
  if (utility.startsWith("inset-shadow")) return "inset-shadow";
  if (isBackdropUtility(utility)) return "backdrop-filter";
  if (isFilterUtility(utility)) return "filter";
  if (STATIC_MASK_UTILITIES.has(utility)) return "mask";
  return null;
}
