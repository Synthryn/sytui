import type {
  ContractError,
  ContractResult,
  DeclaredStyle,
  LengthValue,
  OverflowValue,
} from "../spec/index.ts";
import type {
  AuthorStyle,
  StyleGradient,
  StyleCompiler,
  StyleCompileInput,
  StyleCompilation,
  StyleEnvironment,
  StyleState,
  StyleUtilityLeaf,
  StyleUtilityVariantPrefix,
  StyleTheme,
  StyleShadow,
} from "../core/index.ts";
import type { UIPropValue } from "./types-element.ts";
import { authorPaint } from "./style-rich.ts";

type OptionalOverflow = OverflowValue | undefined;

export type UIStyleTokenName =
  | "default"
  | "canvas"
  | "surface"
  | "raised"
  | "text"
  | "muted"
  | "heading"
  | "accent"
  | "focus"
  | "selection"
  | "border"
  | "success"
  | "warning"
  | "danger";

/** A compiler-checked class list returned by the public `cx` helper. */
export type ComposedClassName = string & {
  /** Stable structural brand shared by source and packed declaration graphs. */
  readonly __sytuiComposedClassName: true;
};

/** Keep the optional strict utility-token contract finite. */
type StyleStateVariantPrefix =
  | "focus"
  | "focus-within"
  | "hover"
  | "selected"
  | "active"
  | "disabled";
type StyleCapabilityVariantPrefix =
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion";
type StyleNamedVariantPrefix = `@${string}`;
type StyleUtilityVariantPair =
  | `${StyleStateVariantPrefix}:${StyleStateVariantPrefix}`
  | `${StyleStateVariantPrefix}:${StyleCapabilityVariantPrefix}`
  | `${StyleCapabilityVariantPrefix}:${StyleStateVariantPrefix}`;

export type StyleUtilityToken<TokenName extends string = UIStyleTokenName> =
  | StyleUtilityLeaf<TokenName>
  | `${StyleUtilityVariantPrefix}:${StyleUtilityLeaf<TokenName>}`
  | `${StyleUtilityVariantPair}:${StyleUtilityLeaf<TokenName>}`
  | `${StyleNamedVariantPrefix}:${StyleUtilityLeaf<TokenName>}`;

/** Compatibility alias for complete class-name strings. */
export type StyleClassName<
  _TokenName extends string = UIStyleTokenName,
  _AliasName extends string = never,
> = string;

type ThemeRecipeNames<Theme extends StyleTheme> = keyof NonNullable<Theme["recipes"]> & string;

/**
 * Compatibility alias for class-name strings on a literal theme.
 * Runtime compilation remains authoritative for utility and alias validation.
 */
export type StyleClassNameForTheme<_Theme extends StyleTheme> = string;

/**
 * Style metadata specialized to a literal theme's vocabulary.
 *
 * Recipe names remain checked at the authoring boundary while utility values
 * stay open for dynamic callers. Runtime compilation remains authoritative for
 * values assembled at runtime.
 */
export type UIStyleForTheme<Theme extends StyleTheme> = Omit<UIStyle, "recipe" | "utilities"> & {
  readonly recipe?: ThemeRecipeNames<Theme>;
  readonly utilities?: StyleClassNameForTheme<Theme> | readonly StyleClassNameForTheme<Theme>[];
};

export type { StyleEnvironment } from "../core/index.ts";
export type { StyleGradient, StyleShadow, StyleTheme, ThemeGlyph } from "../core/index.ts";
export type UILength =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly basisPoints: number }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>;

export interface UILayoutStyle {
  readonly direction?: "column" | "row";
  readonly width?: UILength;
  readonly height?: UILength;
  readonly gap?: number;
  readonly padding?: number;
  readonly paddingTop?: number;
  readonly paddingRight?: number;
  readonly paddingBottom?: number;
  readonly paddingLeft?: number;
  readonly justify?: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
  readonly align?: "start" | "center" | "end" | "stretch";
  readonly textAlign?: "start" | "center" | "end";
  readonly overflow?: OverflowValue;
  readonly overflowX?: OverflowValue;
  readonly overflowY?: OverflowValue;
  readonly scrollbarWidth?: number;
  readonly minWidth?: number;
  readonly minHeight?: number;
  /** Flex growth weight along the parent's main axis; the default is 0. */
  readonly flexGrow?: number;
  /** Flex shrink weight; 0 keeps the item at its base size, the default is 1. */
  readonly flexShrink?: number;
  /** Flex basis along the parent's main axis; a fraction token is rejected when compiled. */
  readonly flexBasis?: UILength;
}

export interface UIPaintStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly emphasis?: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
  readonly border?: string;
  readonly truncate?: boolean;
  readonly radius?: number;
  readonly gradient?: StyleGradient;
  readonly shadow?: StyleShadow;
  readonly opacity?: number;
}

export interface UIInteractionStyle {
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  /**
   * False keeps a focusable control out of pointer focus: a click activates it but leaves
   * focus where it was (for example on an editor), while Tab can still reach it.
   */
  readonly pointerFocus?: boolean;
  readonly pointerEvents?: "auto" | "none";
}

/** A closed typed patch consumed by the canonical core style compiler. */
export interface UIStylePatch {
  readonly layout?: UILayoutStyle;
  readonly paint?: UIPaintStyle;
  readonly interaction?: UIInteractionStyle;
  readonly glyphProfile?: "unicode" | "ascii";
}

export type UIStyleErrorCode =
  | "style-compilation-failed"
  | "style-invalid-value"
  | "style-unknown-key"
  | "style-unknown-utility";

/**
 * Identifies a rejected style authoring value without widening the style
 * contract.  The fields are safe to show in a development error boundary and
 * retain the core compiler code when the failure came from a utility.
 */
export class UIStyleInputError extends Error {
  readonly code: UIStyleErrorCode;
  readonly path: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly coreCode: ContractError["code"] | null;

  constructor(input: {
    readonly code: UIStyleErrorCode;
    readonly path: string;
    readonly expected: string;
    readonly received: string;
    readonly remedy: string;
    readonly coreCode?: ContractError["code"];
  }) {
    super(
      `style ${input.path} received ${input.received}; expected ${input.expected}; ${input.remedy}`,
    );
    this.name = "UIStyleInputError";
    this.code = input.code;
    this.path = input.path;
    this.expected = input.expected;
    this.received = input.received;
    this.remedy = input.remedy;
    this.coreCode = input.coreCode ?? null;
  }
}

/**
 * Per-node style authoring. Utility strings are deliberately bounded at the
 * element boundary and are lowered with recipes, variants, and conditions by
 * the core compiler; arbitrary style keys are not part of this contract.
 */
export interface UIStyle extends UIStylePatch {
  readonly utilities?: string | readonly string[];
  readonly recipe?: string;
  readonly variant?: UIStylePatch;
  readonly conditions?: readonly string[];
}

/** Optional native-backed styles used while an element enters or exits. */
export type UILifecycleMotionPhase =
  | UIStyle
  | Readonly<{
      /** Optional wrapper for callers that keep lifecycle phase styles nested. */
      readonly style: UIStyle;
    }>;

export interface UILifecycleMotion {
  /** Style values sampled before the element's authored style on mount. */
  readonly enter?: UILifecycleMotionPhase;
  /** Style values sampled before the element is removed from the host tree. */
  readonly exit?: UILifecycleMotionPhase;
}
const STYLE_KEYS = [
  "conditions",
  "glyphProfile",
  "interaction",
  "layout",
  "paint",
  "recipe",
  "utilities",
  "variant",
] as const;
const STYLE_PATCH_KEYS = ["glyphProfile", "interaction", "layout", "paint"] as const;
const LAYOUT_KEYS = [
  "align",
  "direction",
  "flexBasis",
  "flexGrow",
  "flexShrink",
  "gap",
  "height",
  "justify",
  "minHeight",
  "minWidth",
  "overflow",
  "overflowX",
  "overflowY",
  "padding",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "scrollbarWidth",
  "textAlign",
  "width",
] as const;
const INTERACTION_KEYS = ["disabled", "focusable", "pointerFocus", "pointerEvents"] as const;
const DIRECTION_VALUES = ["column", "row"] as const;
const JUSTIFY_VALUES = [
  "start",
  "center",
  "end",
  "space-between",
  "space-around",
  "space-evenly",
] as const;
const ALIGN_VALUES = ["start", "center", "end", "stretch"] as const;
const TEXT_ALIGN_VALUES = ["start", "center", "end"] as const;

/** Lower a closed JSX style object through the core compiler. */
export function compileUIStyle(
  value: UIPropValue | undefined,
  compiler: StyleCompiler,
  environment?: StyleEnvironment,
  state?: StyleState,
  classNameValue?: UIPropValue,
): DeclaredStyle | undefined {
  return compileUIStyleCompilation(value, compiler, environment, state, classNameValue)?.style;
}

function validatedStyleInput(
  value: UIPropValue | undefined,
  classNameValue?: UIPropValue,
  environment?: StyleEnvironment,
  state?: StyleState,
): StyleCompileInput | undefined {
  const source = optionalRecord(value, "style");
  const className = optionalString(classNameValue, "className");
  if (source === undefined && className === undefined) return undefined;
  if (source !== undefined) assertKeys(source, STYLE_KEYS, "style");
  const recipe = source === undefined ? undefined : optionalString(source.recipe, "style recipe");
  const variant =
    source === undefined ? undefined : optionalRecord(source.variant, "style variant");
  const styleUtilities = source === undefined ? undefined : utilityInput(source.utilities);
  const conditions =
    source === undefined ? undefined : stringArray(source.conditions, "style conditions");
  return {
    ...(recipe === undefined ? {} : { recipe }),
    ...(variant === undefined
      ? {}
      : { componentVariant: authorStylePatch(variant, "style variant") }),
    ...(className === undefined ? {} : { classUtilities: className }),
    ...(styleUtilities === undefined ? {} : { utilities: styleUtilities }),
    ...(conditions === undefined ? {} : { conditions }),
    ...(source === undefined ? {} : { style: authorStylePatch(source, "style", true) }),
    ...(state === undefined ? {} : { state }),
    ...(environment === undefined ? {} : { environment }),
  };
}

export interface UtilityDiagnostic {
  readonly token: string;
  readonly code: string;
  readonly reason: string;
  readonly remedy: string;
}

export interface UtilityDiagnosticsOptions {
  readonly strict?: boolean;
  readonly warn?: (diagnostic: UtilityDiagnostic) => void;
}

const UNSUPPORTED_UTILITY_CODES: Readonly<Record<string, true>> = {
  SYTUI_STYLE_UNKNOWN_UTILITY: true,
  SYTUI_STYLE_UNSUPPORTED_PROPERTY: true,
  SYTUI_STYLE_UNSUPPORTED_CAPABILITY: true,
  SYTUI_STYLE_UNSUPPORTED_VARIANT: true,
};

function tolerantCompilation(
  input: StyleCompileInput,
  compiler: StyleCompiler,
  diagnostics: UtilityDiagnosticsOptions,
): ContractResult<StyleCompilation> {
  const result = compiler.compile(input);
  if (
    result.ok ||
    diagnostics.strict ||
    !Object.hasOwn(UNSUPPORTED_UTILITY_CODES, result.error.code)
  ) {
    return result;
  }
  const filter = (source: string | readonly string[] | undefined): readonly string[] => {
    const kept: string[] = [];
    for (const token of (typeof source === "string" ? [source] : (source ?? [])).flatMap((entry) =>
      entry.split(/\s+/u).filter(Boolean),
    )) {
      const probe = compiler.compile({
        ...(input.environment === undefined ? {} : { environment: input.environment }),
        utilities: token,
      });
      if (!probe.ok && Object.hasOwn(UNSUPPORTED_UTILITY_CODES, probe.error.code)) {
        diagnostics.warn?.({
          token,
          code: probe.error.code,
          reason: probe.error.expected.join(" or "),
          remedy: probe.error.remedy,
        });
      } else {
        kept.push(token);
      }
    }
    return kept;
  };
  return compiler.compile({
    ...input,
    classUtilities: filter(input.classUtilities),
    utilities: filter(input.utilities),
  });
}

/** Compile JSX style authoring while retaining the renderer-only IR fields. */
export function compileUIStyleCompilation(
  value: UIPropValue | undefined,
  compiler: StyleCompiler,
  environment?: StyleEnvironment,
  state?: StyleState,
  classNameValue?: UIPropValue,
  diagnostics: UtilityDiagnosticsOptions = {},
): StyleCompilation | undefined {
  const input = validatedStyleInput(value, classNameValue, environment, state);
  if (input === undefined) return undefined;
  const utilityPath =
    input.classUtilities !== undefined && input.utilities === undefined
      ? "className"
      : "style.utilities";
  const compiled = tolerantCompilation(input, compiler, diagnostics);
  if (!compiled.ok) {
    const { error } = compiled;
    const code =
      error.expected.length === 1 && error.expected[0] === "a recognized SyTUI utility"
        ? "style-unknown-utility"
        : "style-compilation-failed";
    throw new UIStyleInputError({
      code,
      path: utilityPath,
      expected: error.expected.join(" or "),
      received: error.received.join(", "),
      remedy:
        code === "style-unknown-utility"
          ? "choose a built-in utility or declare a matching theme utility alias and retry"
          : error.remedy,
      coreCode: error.code,
    });
  }
  return compiled.value;
}

function authorStylePatch(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
  allowStyleMetadata = false,
): AuthorStyle {
  assertKeys(source, allowStyleMetadata ? STYLE_KEYS : STYLE_PATCH_KEYS, label);
  const layout = optionalRecord(source.layout, `${label} layout`);
  const paint = optionalRecord(source.paint, `${label} paint`);
  const interaction = optionalRecord(source.interaction, `${label} interaction`);
  const glyphProfile = optionalString(source.glyphProfile, `${label} glyph profile`);
  if (glyphProfile !== undefined && glyphProfile !== "unicode" && glyphProfile !== "ascii")
    throw styleValueError(`${label}.glyphProfile`, glyphProfile, "unicode or ascii");
  return {
    ...(layout === undefined ? {} : { layout: authorLayout(layout, label) }),
    ...(paint === undefined ? {} : { paint: authorPaint(paint, label) }),
    ...(interaction === undefined ? {} : { interaction: authorInteraction(interaction, label) }),
    ...(glyphProfile === undefined ? {} : { glyphProfile }),
  };
}

function authorLayout(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
): NonNullable<AuthorStyle["layout"]> {
  assertKeys(source, LAYOUT_KEYS, `${label} layout`);
  const direction = optionalEnum(
    source.direction,
    `${label}.direction`,
    DIRECTION_VALUES,
    "column or row",
  );
  const justify = optionalEnum(
    source.justify,
    `${label}.justify`,
    JUSTIFY_VALUES,
    "start, center, end, space-between, space-around, or space-evenly",
  );
  const align = optionalEnum(
    source.align,
    `${label}.align`,
    ALIGN_VALUES,
    "start, center, end, or stretch",
  );
  const textAlign = optionalEnum(
    source.textAlign,
    `${label}.textAlign`,
    TEXT_ALIGN_VALUES,
    "start, center, or end",
  );
  const overflow = optionalOverflow(source.overflow, `${label}.overflow`);
  const overflowX = optionalOverflow(source.overflowX, `${label}.overflowX`);
  const overflowY = optionalOverflow(source.overflowY, `${label}.overflowY`);
  return {
    ...(direction === undefined ? {} : { direction }),
    ...(source.width === undefined ? {} : { width: authorLength(source.width, `${label} width`) }),
    ...(source.height === undefined
      ? {}
      : { height: authorLength(source.height, `${label} height`) }),
    ...(source.gap === undefined ? {} : { gap: requiredNumber(source.gap, `${label} gap`) }),
    ...(justify === undefined ? {} : { justify }),
    ...(align === undefined ? {} : { align }),
    ...(textAlign === undefined ? {} : { textAlign }),
    ...(source.padding === undefined
      ? {}
      : { padding: requiredNumber(source.padding, `${label} padding`) }),
    ...(source.paddingTop === undefined
      ? {}
      : { paddingTop: requiredNumber(source.paddingTop, `${label} paddingTop`) }),
    ...(source.paddingRight === undefined
      ? {}
      : { paddingRight: requiredNumber(source.paddingRight, `${label} paddingRight`) }),
    ...(source.paddingBottom === undefined
      ? {}
      : { paddingBottom: requiredNumber(source.paddingBottom, `${label} paddingBottom`) }),
    ...(source.paddingLeft === undefined
      ? {}
      : { paddingLeft: requiredNumber(source.paddingLeft, `${label} paddingLeft`) }),
    ...(overflow === undefined ? {} : { overflow }),
    ...(overflowX === undefined ? {} : { overflowX }),
    ...(overflowY === undefined ? {} : { overflowY }),
    ...(source.scrollbarWidth === undefined
      ? {}
      : { scrollbarWidth: requiredNumber(source.scrollbarWidth, `${label} scrollbarWidth`) }),
    ...(source.minWidth === undefined
      ? {}
      : { minWidth: requiredNumber(source.minWidth, `${label} minWidth`) }),
    ...(source.minHeight === undefined
      ? {}
      : { minHeight: requiredNumber(source.minHeight, `${label} minHeight`) }),
    ...(source.flexGrow === undefined
      ? {}
      : { flexGrow: requiredNumber(source.flexGrow, `${label} flexGrow`) }),
    ...(source.flexShrink === undefined
      ? {}
      : { flexShrink: requiredNumber(source.flexShrink, `${label} flexShrink`) }),
    ...(source.flexBasis === undefined
      ? {}
      : { flexBasis: authorFlexBasis(source.flexBasis, `${label} flexBasis`) }),
  };
}

function optionalOverflow(value: UIPropValue | undefined, label: string): OptionalOverflow {
  const valueText = optionalString(value, label);
  if (valueText !== undefined && !isOverflowValue(valueText))
    throw styleValueError(label, valueText, "clip, hidden, scroll, or visible");
  return valueText;
}

function optionalEnum<Value extends string>(
  value: UIPropValue | undefined,
  label: string,
  allowed: readonly Value[],
  expected: string,
): Value | undefined {
  const valueText = optionalString(value, label);
  if (valueText === undefined) return undefined;
  const matched = allowed.find((candidate) => candidate === valueText);
  if (matched === undefined) throw styleValueError(label, valueText, expected);
  return matched;
}

const isOverflowValue = (value: string): value is OverflowValue =>
  value === "clip" || value === "hidden" || value === "scroll" || value === "visible";

function authorInteraction(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
): NonNullable<AuthorStyle["interaction"]> {
  assertKeys(source, INTERACTION_KEYS, `${label} interaction`);
  // Pointer focus is host focus policy read from the element's own style, not compiled style.
  if (source.pointerFocus !== undefined) {
    if (label !== "style")
      throw styleValueError(
        `${label}.interaction.pointerFocus`,
        source.pointerFocus,
        "pointerFocus only on the element's own style.interaction",
      );
    requiredBoolean(source.pointerFocus, `${label} pointer focus`);
  }
  const pointerEvents = optionalString(source.pointerEvents, `${label} pointer events`);
  if (pointerEvents !== undefined && pointerEvents !== "auto" && pointerEvents !== "none")
    throw styleValueError(`${label}.pointerEvents`, pointerEvents, "auto or none");
  return {
    ...(source.disabled === undefined
      ? {}
      : { disabled: requiredBoolean(source.disabled, `${label} disabled`) }),
    ...(source.focusable === undefined
      ? {}
      : { focusable: requiredBoolean(source.focusable, `${label} focusable`) }),

    ...(pointerEvents === undefined ? {} : { pointerEvents }),
  };
}

function authorLength(value: UIPropValue, label: string): LengthValue {
  const source = recordValue(value);
  if (source === null) throw styleValueError(label, value, "a bounded length object");
  const kind = requiredString(source.kind, `${label} kind`);
  switch (kind) {
    case "auto":
      assertKeys(source, ["kind"], label);
      return { kind };
    case "cells":
      assertKeys(source, ["kind", "value"], label);
      return { kind, value: requiredNumber(source.value, `${label} cells`) };
    case "percent":
      assertKeys(source, ["kind", "basisPoints"], label);
      return { kind, basisPoints: requiredNumber(source.basisPoints, `${label} basis points`) };
    case "fraction":
      assertKeys(source, ["kind", "weight"], label);
      return { kind, weight: requiredNumber(source.weight, `${label} weight`) };
    default:
      throw styleValueError(`${label}.kind`, kind, "auto, cells, percent, or fraction");
  }
}

function authorFlexBasis(value: UIPropValue, label: string): LengthValue {
  const length = authorLength(value, label);
  if (length.kind === "fraction") {
    throw styleValueError(`${label}.kind`, "fraction", "auto, cells, or percent");
  }
  return length;
}

function utilityInput(value: UIPropValue | undefined): string | readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  const values = arrayValue(value);
  if (values === null) throw styleValueError("style.utilities", value, "text or a text array");
  return Object.freeze(values.map((item, index) => requiredString(item, `style utility ${index}`)));
}

function stringArray(value: UIPropValue | undefined, label: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  const values = arrayValue(value);
  if (values === null) throw styleValueError(label, value, "a text array");
  return Object.freeze(values.map((item, index) => requiredString(item, `${label} ${index}`)));
}

function optionalRecord(
  value: UIPropValue | undefined,
  label: string,
): Readonly<Record<string, UIPropValue>> | undefined {
  if (value === undefined) return undefined;
  const source = recordValue(value);
  if (source === null) throw styleValueError(label, value, "a bounded object");
  return source;
}

function assertKeys(
  source: Readonly<Record<string, UIPropValue>>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) {
      throw new UIStyleInputError({
        code: "style-unknown-key",
        path: `${label}.${key}`,
        expected: `one of ${allowed.join(", ")}`,
        received: key,
        remedy: `remove the unknown ${label} property or use a supported style key`,
      });
    }
  }
}

function optionalString(value: UIPropValue | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, label);
}

function requiredString(value: UIPropValue | undefined, label: string): string {
  if (typeof value !== "string") throw styleValueError(label, value, "text");
  return value;
}

function requiredBoolean(value: UIPropValue | undefined, label: string): boolean {
  if (typeof value !== "boolean") throw styleValueError(label, value, "boolean");
  return value;
}

function requiredNumber(value: UIPropValue | undefined, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw styleValueError(label, value, "a safe integer");
  }
  return value;
}

function styleValueError(
  path: string,
  value: UIPropValue | undefined,
  expected: string,
): UIStyleInputError {
  return new UIStyleInputError({
    code: "style-invalid-value",
    path,
    expected,
    received: diagnosticValue(value),
    remedy: `replace ${path} with ${expected}`,
  });
}

function diagnosticValue(value: UIPropValue | undefined): string {
  if (value === undefined) return "missing";
  if (typeof value === "string") {
    const normalized = replaceTerminalControls(value);
    return /^[A-Za-z0-9@._:+/-]{1,128}$/u.test(normalized)
      ? normalized
      : `<string:${normalized.length}>`;
  }
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return Array.isArray(value) ? `<array:${value.length}>` : "<object>";
}

function replaceTerminalControls(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    output +=
      codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) ? "�" : value.charAt(index);
  }
  return output;
}

function recordValue(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isRecord(value) ? value : null;
}

function arrayValue(value: UIPropValue | undefined): readonly UIPropValue[] | null {
  return Array.isArray(value) ? value : null;
}

function isRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
