import { defineTheme } from "@sytui/core";
import { jsx, type UIComponentForTheme, type UIElement, type UIPropsForTheme } from "@sytui/jsx";
import { Button, Tabs, Text, type TextProps } from "../../dist/index.js";

const readonlyTextProps = Object.freeze({ text: "ready", tone: "accent" } as const);
const stringKeySpreadOnlyProps = Object.freeze({
  ...readonlyTextProps,
  key: "string-spread",
} as const);
const numberKeySpreadOnlyProps = Object.freeze({ ...readonlyTextProps, key: 0 } as const);
const bigintKeySpreadOnlyProps = Object.freeze({ ...readonlyTextProps, key: 7n } as const);

export const stringKeyBeforeSpread: UIElement = <Text key="string-before" {...readonlyTextProps} />;
export const stringKeyAfterSpread: UIElement = <Text {...readonlyTextProps} key="string-after" />;
export const stringKeySpreadOnly: UIElement = <Text {...stringKeySpreadOnlyProps} />;
export const numberKeyBeforeSpread: UIElement = <Text key={0} {...readonlyTextProps} />;
export const numberKeyAfterSpread: UIElement = <Text {...readonlyTextProps} key={0} />;
export const numberKeySpreadOnly: UIElement = <Text {...numberKeySpreadOnlyProps} />;
export const bigintKeyBeforeSpread: UIElement = <Text key={7n} {...readonlyTextProps} />;
export const bigintKeyAfterSpread: UIElement = <Text {...readonlyTextProps} key={7n} />;
export const bigintKeySpreadOnly: UIElement = <Text {...bigintKeySpreadOnlyProps} />;
export const emptyText: UIElement = <Text />;

// @ts-expect-error JSX keys accept only the declared key primitives.
const invalidBooleanKey = <Button key={true} />;

// @ts-expect-error Ordinary component props retain their declared value types.
const invalidLabel = <Button label={false} />;

// @ts-expect-error Text props retain their declared value types.
const invalidText = <Text text={5} />;

// @ts-expect-error Text tone stays a literal union.
const invalidTone = <Text text="ready" tone="loud" />;

// @ts-expect-error Tabs requires its item collection.
const missingTabsItems = <Tabs />;

// @ts-expect-error Catalogue props remain exact on JSX literals.
const unknownLiteral = <Text text="ready" texxt="typo" />;

const unknownVariableProps = { text: "ready", texxt: "typo" } as const;
// @ts-expect-error Catalogue props remain exact on variable spreads.
const unknownVariableSpread = <Text {...unknownVariableProps} />;

const reservedKeyProps = { text: "ready", key: "factory-key" } as const;
// @ts-expect-error Reserved JSX keys are not direct catalogue props.
Text(reservedKeyProps);
// @ts-expect-error JSX factories keep exact component props and take keys separately.
jsx(Text, reservedKeyProps);

function GenericText<Tone extends "accent" | "muted">(props: {
  readonly tone: Tone;
  readonly observe: (tone: Tone) => void;
}): UIElement {
  props.observe(props.tone);
  return Text({ text: "generic", tone: props.tone });
}

export const contextuallyTypedText: UIElement = (
  <GenericText
    tone="accent"
    observe={(tone) => {
      const inferredTone: "accent" = tone;
      void inferredTone;
    }}
  />
);

const mutedObserver = (tone: "muted"): void => void tone;
// @ts-expect-error JSX context keeps the generic observer narrowed to the literal tone.
const invalidGenericObserver = <GenericText tone="accent" observe={mutedObserver} />;

const literalTheme = defineTheme({
  id: "catalogue-jsx-key-theme",
  mode: "dark",
  colorDepth: "truecolor",
  tokens: { surface: "surface", brand: "brand" },
  tokenAliases: { primary: "brand" },
  utilityAliases: { card: "bg-brand" },
  glyphs: {},
});
const themeWithRecipe = {
  ...literalTheme,
  recipes: { card: { base: { paint: { background: "surface" } } } },
} as const;
type ThemedTextProps = UIPropsForTheme<TextProps, typeof themeWithRecipe>;
declare const ThemedText: UIComponentForTheme<typeof Text, typeof themeWithRecipe>;

const themedTextProps = {
  text: "themed",
  className: "card fg-primary",
  style: { recipe: "card", utilities: ["hover:card", "fg-primary"] },
} as const satisfies ThemedTextProps;
export const themedCatalogueText: UIElement = <ThemedText {...themedTextProps} key={7n} />;

const invalidThemedTextProps = { text: "themed", style: { recipe: "missing" } } as const;
// @ts-expect-error Theme-specialized catalogue props reject recipes absent from the theme.
const invalidThemedCatalogueText = <ThemedText {...invalidThemedTextProps} />;

void [
  invalidBooleanKey,
  invalidLabel,
  invalidText,
  invalidTone,
  missingTabsItems,
  unknownLiteral,
  unknownVariableSpread,
  invalidGenericObserver,
  invalidThemedCatalogueText,
];
