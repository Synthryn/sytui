import type {
  StyleTheme,
  StyleUtilityLeaf,
  StyleUtilityVariantPrefix,
} from "./core/style-types.ts";

type SytuiStyleTokenName =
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

type SytuiStyleStateVariantPrefix =
  | "focus"
  | "focus-within"
  | "hover"
  | "selected"
  | "active"
  | "disabled";
type SytuiStyleCapabilityVariantPrefix =
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion";
type SytuiStyleNamedVariantPrefix = `@${string}`;
type SytuiStyleUtilityVariantPair =
  | `${SytuiStyleStateVariantPrefix}:${SytuiStyleStateVariantPrefix}`
  | `${SytuiStyleStateVariantPrefix}:${SytuiStyleCapabilityVariantPrefix}`
  | `${SytuiStyleCapabilityVariantPrefix}:${SytuiStyleStateVariantPrefix}`;

/** One statically discoverable utility accepted by facade-owned components. */
export type SytuiStyleUtilityToken<TokenName extends string = SytuiStyleTokenName> =
  | StyleUtilityLeaf<TokenName>
  | `${StyleUtilityVariantPrefix}:${StyleUtilityLeaf<TokenName>}`
  | `${SytuiStyleUtilityVariantPair}:${StyleUtilityLeaf<TokenName>}`
  | `${SytuiStyleNamedVariantPrefix}:${StyleUtilityLeaf<TokenName>}`;

/**
 * Bounded Tailwind-like class text for facade-owned component contracts.
 * Runtime compilation remains authoritative for dynamic theme vocabulary.
 */
export type SytuiStyleClassName<
  _TokenName extends string = SytuiStyleTokenName,
  _AliasName extends string = never,
> = string;

/** Class vocabulary derived from a literal public theme. */
export type SytuiStyleClassNameForTheme<_Theme extends StyleTheme> = string;

/** Structural brand shared by source and packed declaration graphs. */
export type SytuiComposedClassName = string & {
  readonly __sytuiComposedClassName: true;
};

/** Conditional class values accepted by the facade's {@link cx} helper. */
export type SytuiClassNameValue =
  | string
  | false
  | null
  | undefined
  | readonly SytuiClassNameValue[];
