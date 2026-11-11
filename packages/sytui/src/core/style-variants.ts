import type { ColorDepth, StyleEnvironment, StyleState, StyleVariantAttributes } from "./style.ts";
import {
  MAPPED_UNSUPPORTED_VARIANT_NAMES,
  TAILWIND_VARIANT_CASCADE_ORDER,
} from "./style-variant-tables.ts";

export {
  DEFAULT_STYLE_BREAKPOINTS,
  DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
} from "./style-variant-tables.ts";
export {
  MAX_STYLE_ARBITRARY_VARIANT_LENGTH,
  MAX_STYLE_VARIANTS,
  parseStyleUtility,
  parseStyleUtilityToken,
  parseStyleVariant,
  parseStyleVariantChain,
  splitStyleUtilityToken,
} from "./style-variant-parser.ts";
export {
  composeStyleVariants,
  evaluateStyleVariant,
  evaluateStyleVariants,
  styleVariantCascadeValue,
} from "./style-variant-evaluator.ts";

export type StyleVariantKind =
  | "arbitrary"
  | "aria"
  | "capability"
  | "condition"
  | "container"
  | "dark"
  | "data"
  | "direction"
  | "group"
  | "has"
  | "motion"
  | "peer"
  | "pseudo"
  | "responsive"
  | "state"
  | "supports"
  | "unsupported";

/** One validated Tailwind-like prefix. */
export interface ParsedStyleVariant {
  readonly raw: string;
  readonly kind: StyleVariantKind;
  /** The semantic name, such as `hover`, `sm`, or `expanded`. */
  readonly name: string;
  /** A bounded payload for attribute, breakpoint, or arbitrary variants. */
  readonly value: string | null;
  /** Selector text retained only for arbitrary selector variants. */
  readonly selector: string | null;
}

/** A utility body and its prefixes, split without losing nested colons. */
export interface ParsedStyleUtility {
  readonly raw: string;
  readonly utility: string;
  readonly variants: readonly ParsedStyleVariant[];
  readonly canonical: string;
}

export interface StyleVariantParseOptions {
  readonly breakpoints?: Readonly<Record<string, number>>;
}

export interface SplitStyleUtility {
  readonly prefixes: readonly string[];
  readonly utility: string;
}

export interface StyleVariantRelationshipContext {
  readonly state?: Readonly<Record<string, boolean | undefined>>;
  readonly aria?: StyleVariantAttributes;
  readonly data?: StyleVariantAttributes;
  readonly selectors?: readonly string[];
}

/** Evidence available to the variant evaluator. Missing evidence is not truth. */
export interface StyleVariantContext {
  readonly colorScheme?: "dark" | "light";
  readonly colorDepth?: ColorDepth;
  readonly mouse?: boolean;
  readonly reducedMotion?: boolean;
  readonly direction?: "ltr" | "rtl";
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly containerWidth?: number;
  readonly containerHeight?: number;
  readonly containerName?: string;
  readonly conditions?: ReadonlySet<string> | readonly string[];
  readonly supports?: ReadonlySet<string> | readonly string[];
  readonly arbitrary?: ReadonlySet<string> | readonly string[];
  readonly breakpoints?: Readonly<Record<string, number>>;
  readonly containerBreakpoints?: Readonly<Record<string, number>>;
  readonly state?: Readonly<Record<string, boolean | undefined>>;
  readonly group?: StyleVariantRelationshipContext;
  readonly peer?: StyleVariantRelationshipContext;
  readonly has?: ReadonlySet<string> | readonly string[];
  readonly aria?: StyleVariantAttributes;
  readonly data?: StyleVariantAttributes;
}

export type StyleVariantStatus = "active" | "inactive" | "unsupported";

/** One evaluated prefix, including an explicit unsupported reason. */
export interface StyleVariantEvaluation {
  readonly variant: ParsedStyleVariant;
  readonly status: StyleVariantStatus;
  readonly reason: string | null;
}

/** Deterministic composition result for a complete prefix chain. */
export interface StyleVariantComposition {
  readonly utility: ParsedStyleUtility;
  readonly evaluations: readonly StyleVariantEvaluation[];
  readonly status: StyleVariantStatus;
}

/** Return the stable Tailwind registration rank used for utility stacking. */
export function styleVariantCascadeOrder(
  parsed: Pick<ParsedStyleVariant, "kind" | "name">,
): number {
  if (parsed.kind === "container") return TAILWIND_VARIANT_CASCADE_ORDER.container;
  if (parsed.kind === "responsive") {
    if (parsed.name.startsWith("max:")) return TAILWIND_VARIANT_CASCADE_ORDER.max;
    if (parsed.name.startsWith("min:")) return TAILWIND_VARIANT_CASCADE_ORDER.min;
    return TAILWIND_VARIANT_CASCADE_ORDER[parsed.name] ?? TAILWIND_VARIANT_CASCADE_ORDER.min;
  }
  const exact = TAILWIND_VARIANT_CASCADE_ORDER[parsed.name];
  if (exact !== undefined) return exact;
  if (parsed.kind === "group") return TAILWIND_VARIANT_CASCADE_ORDER.group;
  if (parsed.kind === "peer") return TAILWIND_VARIANT_CASCADE_ORDER.peer;
  if (parsed.kind === "has") return TAILWIND_VARIANT_CASCADE_ORDER.has;
  if (parsed.kind === "aria") return TAILWIND_VARIANT_CASCADE_ORDER.aria;
  if (parsed.kind === "data") return TAILWIND_VARIANT_CASCADE_ORDER.data;
  if (parsed.kind === "supports") return TAILWIND_VARIANT_CASCADE_ORDER.supports;
  if (parsed.kind === "arbitrary" || parsed.kind === "unsupported") return 1_000;
  return 290;
}

/** Return whether a parsed prefix is a canonical mapping diagnostic. */
export function isMappedUnsupportedStyleVariant(
  parsed: Pick<ParsedStyleVariant, "name"> | undefined,
): boolean {
  return (
    parsed !== undefined &&
    (MAPPED_UNSUPPORTED_VARIANT_NAMES.has(parsed.name) || parsed.name.startsWith("not-"))
  );
}

/** Build evaluator evidence from the existing style compiler inputs. */
export function styleVariantContext(
  state: StyleState,
  capabilities: {
    readonly colorDepth: ColorDepth;
    readonly mouse: boolean;
    readonly reducedMotion: boolean;
  },
  environment: StyleEnvironment,
  conditions: ReadonlySet<string>,
): StyleVariantContext {
  const localState = Object.fromEntries(
    Object.entries(state).filter(([, value]) => typeof value === "boolean"),
  ) as Readonly<Record<string, boolean>>;
  return Object.freeze({
    colorScheme: environment.colorScheme ?? "dark",
    colorDepth: capabilities.colorDepth,
    mouse: capabilities.mouse,
    reducedMotion: capabilities.reducedMotion,
    direction: environment.direction,
    viewportWidth: environment.viewportWidth ?? environment.viewport?.width,
    viewportHeight: environment.viewportHeight ?? environment.viewport?.height,
    containerWidth: environment.containerWidth ?? environment.container?.width,
    containerHeight: environment.containerHeight ?? environment.container?.height,
    containerName: environment.container?.name,
    conditions,
    supports: environment.supports,
    arbitrary: environment.arbitrary,
    breakpoints: environment.breakpoints,
    containerBreakpoints: environment.containerBreakpoints,
    state: localState,
    group: state.group,
    peer: state.peer,
    has: state.has,
    aria: state.aria,
    data: state.data,
  });
}
