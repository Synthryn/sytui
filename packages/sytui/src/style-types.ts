import type { SytuiStyleAttribute, SytuiStyleTokenName, SytuiTheme } from "./public-types.ts";

type SytuiStyleVariantPrefix =
  | "focus"
  | "focus-within"
  | "hover"
  | "selected"
  | "active"
  | "disabled"
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion"
  | `@${string}`;

type SytuiStyleUtilityLeaf<TokenName extends string> =
  | "row"
  | "col"
  | "grow"
  | `gap-${number}`
  | `p-${number}`
  | `w-${number}`
  | `h-${number}`
  | `min-w-${number}`
  | `min-h-${number}`
  | "overflow-clip"
  | "overflow-scroll"
  | "overflow-visible"
  | SytuiStyleAttribute
  | "truncate"
  | "disabled"
  | `fg-${TokenName}`
  | `text-${TokenName}`
  | `bg-${TokenName}`
  | `border-${TokenName}`;

type SytuiStyleUtilityName<Name extends string> = Name extends `${string}:${string}` ? never : Name;

type SytuiStyleUtilityWithVariants<Body extends string> =
  | Body
  | `${SytuiStyleVariantPrefix}:${Body}`
  | `${SytuiStyleVariantPrefix}:${SytuiStyleVariantPrefix}:${Body}`;

/** One statically discoverable utility accepted by facade-owned components. */
export type SytuiStyleUtilityToken<TokenName extends string = SytuiStyleTokenName> =
  SytuiStyleUtilityWithVariants<SytuiStyleUtilityLeaf<TokenName>>;

type SytuiStyleUtilityAlias<AliasName extends string> = SytuiStyleUtilityWithVariants<
  SytuiStyleUtilityName<AliasName>
>;

type SytuiStyleClassToken<TokenName extends string, AliasName extends string> =
  | SytuiStyleUtilityToken<TokenName>
  | SytuiStyleUtilityAlias<AliasName>;

type SytuiStyleClassBody<TokenName extends string, AliasName extends string> =
  | SytuiStyleUtilityLeaf<TokenName>
  | SytuiStyleUtilityName<AliasName>;

type SytuiStyleClassPair<
  TokenName extends string,
  AliasName extends string,
> = `${SytuiStyleClassBody<TokenName, AliasName>} ${SytuiStyleClassBody<TokenName, AliasName>}`;

type SytuiStyleClassTripleBody<TokenName extends string, AliasName extends string> =
  | "row"
  | "col"
  | `gap-${number}`
  | `p-${number}`
  | `bg-${SytuiStyleUtilityName<TokenName>}`
  | SytuiStyleUtilityName<AliasName>;

type SytuiStyleClassSequence<TokenName extends string, AliasName extends string> =
  | SytuiStyleClassToken<TokenName, AliasName>
  | SytuiStyleClassPair<TokenName, AliasName>
  | `${SytuiStyleClassTripleBody<TokenName, AliasName>} ${SytuiStyleClassTripleBody<TokenName, AliasName>} ${SytuiStyleClassTripleBody<TokenName, AliasName>}`
  | `${SytuiStyleClassTripleBody<TokenName, AliasName>} ${SytuiStyleClassTripleBody<TokenName, AliasName>} ${SytuiStyleClassBody<TokenName, AliasName>}`;

/**
 * Bounded Tailwind-like class text for facade-owned component contracts.
 * Three static utility bodies are admitted without expanding the template
 * union across every possible class-list length. Runtime-defined theme
 * aliases and longer lists remain available through {@link cx}; a literal
 * never hides an unknown trailing token.
 */
export type SytuiStyleClassName<
  TokenName extends string = SytuiStyleTokenName,
  AliasName extends string = never,
> = SytuiStyleClassSequence<TokenName, AliasName> | SytuiComposedClassName;

/** Class vocabulary derived from a literal public theme. */
export type SytuiStyleClassNameForTheme<Theme extends SytuiTheme> = SytuiStyleClassName<
  (keyof Theme["tokens"] & string) | (keyof NonNullable<Theme["tokenAliases"]> & string),
  keyof NonNullable<Theme["utilityAliases"]> & string
>;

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
