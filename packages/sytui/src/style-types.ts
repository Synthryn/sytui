import type {
  ClassNameValue,
  ComposedClassName,
  StyleClassName,
  StyleClassNameForTheme,
  StyleUtilityToken,
} from "@sytui/jsx";
import type { StyleTheme } from "@sytui/core";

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

/** One statically discoverable utility accepted by facade-owned components. */
export type SytuiStyleUtilityToken<TokenName extends string = SytuiStyleTokenName> =
  StyleUtilityToken<TokenName>;

/**
 * Bounded Tailwind-like class text for facade-owned component contracts.
 * The facade reuses the JSX contract so both public entry points reject the
 * same unknown tokens without maintaining a second expanding union.
 */
export type SytuiStyleClassName<
  TokenName extends string = SytuiStyleTokenName,
  AliasName extends string = never,
> = StyleClassName<TokenName, AliasName>;

/** Class vocabulary derived from a literal public theme. */
export type SytuiStyleClassNameForTheme<Theme extends StyleTheme> = StyleClassNameForTheme<Theme>;

/** Structural brand shared by source and packed declaration graphs. */
export type SytuiComposedClassName = ComposedClassName;

/** Conditional class values accepted by the facade's {@link cx} helper. */
export type SytuiClassNameValue = ClassNameValue;
