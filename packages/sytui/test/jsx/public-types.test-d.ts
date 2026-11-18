import { expectTypeOf, test } from "vitest";
import { defineTheme } from "../../src/core/style-dx.ts";
import {
  cx,
  jsx,
  type ComposedClassName,
  type StyleClassName,
  type StyleUtilityToken,
  type Text,
  type TextProps,
  type UIComponentProps,
  type UIStyleForTheme,
  type UIStyleTokenName,
} from "../../src/jsx/index.ts";

const themeWithRecipe = defineTheme({
  id: "literal-theme",
  mode: "dark",
  colorDepth: "truecolor",
  tokens: { surface: "surface", brand: "brand" },
  tokenAliases: { primary: "brand" },
  utilityAliases: { card: "bg-brand" },
  recipes: { card: { base: { paint: { background: "surface" } } } },
  glyphs: {},
});

test("a token separator belongs to the utility grammar, not a token name", () => {
  expectTypeOf<"fg-brand">().toExtend<StyleUtilityToken<"brand">>();
  expectTypeOf<"fg-brand:light">().not.toExtend<StyleUtilityToken<"brand:light">>();
  expectTypeOf<"card:compact">().toExtend<StyleClassName<UIStyleTokenName, "card:compact">>();
});

test("a recipe absent from the literal theme does not enter the facade", () => {
  type Style = UIStyleForTheme<typeof themeWithRecipe>;
  expectTypeOf<{
    readonly recipe: "card";
    readonly utilities: readonly ["hover:card", "fg-primary"];
  }>().toExtend<Style>();
  expectTypeOf<{ readonly recipe: "missing" }>().not.toExtend<Style>();
});

test("compositions that can be empty are not marked present", () => {
  expectTypeOf(cx("row", false, [undefined, "gap-1"])).toExtend<ComposedClassName>();
  expectTypeOf(cx("")).not.toExtend<ComposedClassName>();
  expectTypeOf(cx(" \t\n")).not.toExtend<ComposedClassName>();
});

test("exact component contracts reject unknown keys held in a variable", () => {
  type Valid = { readonly text: string };
  type Typo = { readonly text: string; readonly texxt: string };
  expectTypeOf<Valid>().toExtend<UIComponentProps<TextProps, Valid>>();
  expectTypeOf<Typo>().not.toExtend<UIComponentProps<TextProps, Typo>>();
  expectTypeOf(jsx<typeof Text, Typo>)
    .parameter(1)
    .toEqualTypeOf<UIComponentProps<TextProps, Typo> | undefined>();
});
