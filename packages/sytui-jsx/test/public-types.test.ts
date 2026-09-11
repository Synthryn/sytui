import { describe, expect, it } from "vitest";
import { defineTheme } from "@sytui/core";

import {
  Text,
  cx,
  jsx,
  type StyleClassName,
  type StyleClassNameForTheme,
  type StyleUtilityToken,
  type ComposedClassName,
  type TextProps,
  type UIComponent,
  type UIComponentForTheme,
  type UICommonPropsForTheme,
  type UIPropsForTheme,
  type UIStyleForTheme,
  type UIStyleTokenName,
} from "../src/index.ts";

const literalTheme = defineTheme({
  id: "literal-theme",
  mode: "dark",
  colorDepth: "truecolor",
  tokens: { surface: "surface", brand: "brand" },
  tokenAliases: { primary: "brand" },
  utilityAliases: { card: "bg-brand" },
  glyphs: {},
});

type ThemedTextProps = UIPropsForTheme<TextProps, typeof literalTheme>;
type ThemedText = UIComponentForTheme<typeof Text, typeof literalTheme>;
const themedText: ThemedText = (props: ThemedTextProps) =>
  Text({
    ...props,
    className: props.className === undefined ? undefined : cx(props.className),
  });

function composePossiblyWhitespace(first: " " | "row"): ComposedClassName | undefined {
  return cx(first);
}

describe("JSX style authoring types", () => {
  it("accepts bounded utility lists used by the starter", () => {
    const className: StyleClassName = "row gap-1";
    const longerClassName: StyleClassName = "col gap-1 bg-canvas";
    const flexRowClassName: StyleClassName = "flex-row gap-1";
    const flexColClassName: StyleClassName = "flex-col gap-1 p-1";
    const longClassName = cx("row gap-1", "p-1", "bg-surface", "fg-text", "border-border");
    const compoundClassName: StyleClassName = "focus:selected:bg-accent";
    const hoverClassName: StyleClassName = "hover:bg-accent";
    const typographyClassName: StyleClassName = "text-center font-bold";
    const customThemeUtility: StyleUtilityToken<"brand"> = "fg-brand";
    const element = Text({ text: "ready" });

    expect(element.props.text).toBe("ready");
    expect(className).toBe("row gap-1");
    expect(longerClassName).toBe("col gap-1 bg-canvas");
    expect(flexRowClassName).toBe("flex-row gap-1");
    expect(flexColClassName).toBe("flex-col gap-1 p-1");
    expect(longClassName).toBe("row gap-1 p-1 bg-surface fg-text border-border");
    expect(compoundClassName).toBe("focus:selected:bg-accent");
    expect(hoverClassName).toBe("hover:bg-accent");
    expect(typographyClassName).toBe("text-center font-bold");
    expect(customThemeUtility).toBe("fg-brand");
  });

  it("accepts runtime-supported layout and paint utility compositions", () => {
    const utilityClassNames: readonly StyleClassName[] = [
      "col gap-1 px-1",
      "flex-row gap-1",
      "flex-col gap-1 p-1",
      "col gap-1 py-1",
      "col gap-1 pt-1",
      "col gap-1 pr-1",
      "col gap-1 pb-1",
      "col gap-1 pl-1",
      "col gap-1 pbs-1",
      "col gap-1 pbe-1",
      "col gap-1 w-full",
      "col gap-1 h-full",
      "col gap-1 overflow-hidden",
      "col gap-1 opacity-50",
      "col gap-1 rounded-md",
      "col gap-1 rounded-2",
      "col gap-1 justify-start",
      "col gap-1 justify-between",
      "col gap-1 items-center",
      "col gap-1 items-stretch",
      "col gap-1 font-bold",
      "col gap-1 text-left",
      "col gap-1 text-end",
    ];

    // Logical inline-start/end padding still requires effective-direction-aware lowering.
    // @ts-expect-error Runtime support is intentionally fail-closed for logical padding.
    const unsupportedLogicalPadding: StyleClassName = "ps-1";
    // @ts-expect-error Runtime support is intentionally fail-closed for logical padding.
    const unsupportedLogicalPaddingEnd: StyleClassName = "pe-1";
    // @ts-expect-error Corner-specific radius has no retained terminal route.
    const unsupportedCornerRadius: StyleClassName = "rounded-t-xl";

    expect(utilityClassNames).toHaveLength(23);
    expect(unsupportedLogicalPadding).toBe("ps-1");
    expect(unsupportedLogicalPaddingEnd).toBe("pe-1");
    expect(unsupportedCornerRadius).toBe("rounded-t-xl");
  });

  it("marks compositions with a present first value as non-optional", () => {
    const composed: ComposedClassName = cx("row", false, [undefined, "gap-1"]);
    const maybeComposed: ComposedClassName | undefined = cx(false, undefined);

    // @ts-expect-error An empty literal can produce an empty composition.
    const emptyComposed: ComposedClassName = cx("");
    // @ts-expect-error Whitespace-only literals can produce an empty composition.
    const whitespaceComposed: ComposedClassName = cx(" \t\n");
    const maybeWhitespace = composePossiblyWhitespace(" ");

    expect(composed).toBe("row gap-1");
    expect(maybeComposed).toBeUndefined();
    expect(cx(" \t\n")).toBeUndefined();
    expect(cx("")).toBeUndefined();
    expect(emptyComposed).toBeUndefined();
    expect(whitespaceComposed).toBeUndefined();
    expect(maybeWhitespace).toBeUndefined();
  });

  it("rejects misspelled utility and theme tokens at declaration time", () => {
    // @ts-expect-error Misspelled structural utility must not enter the facade.
    const misspelledUtility: StyleClassName = "roow";
    // @ts-expect-error Misspelled built-in theme token must not enter the facade.
    const misspelledToken: StyleClassName = "fg-acccent";
    // @ts-expect-error Misspelled later utility bodies must not be hidden by a trailing string.
    const misspelledLaterToken: StyleClassName = "row gap-1 roow";

    expect(misspelledUtility).toBe("roow");
    expect(misspelledToken).toBe("fg-acccent");
    expect(misspelledLaterToken).toBe("row gap-1 roow");
  });

  it("keeps variant separators out of custom utility names", () => {
    // @ts-expect-error A token separator belongs to the utility grammar, not a token name.
    const invalidToken: StyleUtilityToken<"brand:light"> = "fg-brand:light";
    // @ts-expect-error A theme alias separator belongs to the utility grammar, not an alias name.
    const invalidAlias: StyleClassName<UIStyleTokenName, "card:compact"> = "card:compact";

    expect(invalidToken).toBe("fg-brand:light");
    expect(invalidAlias).toBe("card:compact");
  });

  it("can opt a component library into literal theme utility aliases", () => {
    const className: StyleClassNameForTheme<typeof literalTheme> = "card fg-primary";
    const tripleClassName: StyleClassNameForTheme<typeof literalTheme> = "col gap-1 card";
    const compoundAlias = cx("focus:mouse:card", "fg-primary");
    const common: UICommonPropsForTheme<typeof literalTheme> = {
      className: "card fg-brand",
    };

    // @ts-expect-error An alias outside the literal theme must not enter the opted-in contract.
    const misspelledAlias: StyleClassNameForTheme<typeof literalTheme> = "crad";
    // @ts-expect-error A token alias is only valid as a color utility, not as an alias utility.
    const tokenAliasUtility: StyleClassNameForTheme<typeof literalTheme> = "primary";

    expect(className).toBe("card fg-primary");
    expect(tripleClassName).toBe("col gap-1 card");
    expect(compoundAlias).toBe("focus:mouse:card fg-primary");
    expect(common.className).toBe("card fg-brand");
    expect(misspelledAlias).toBe("crad");
    expect(tokenAliasUtility).toBe("primary");
  });

  it("binds catalogue shapes to a literal theme through an explicit type path", () => {
    const element = themedText({ className: "card fg-brand", text: "ready" });

    expect(element.props.className).toBe("card fg-brand");
  });

  it("specializes recipes and utility arrays without widening the theme contract", () => {
    const themeWithRecipe = {
      ...literalTheme,
      recipes: { card: { base: { paint: { background: "surface" } } } },
    } as const;
    const style: UIStyleForTheme<typeof themeWithRecipe> = {
      recipe: "card",
      utilities: ["hover:card", "fg-primary"],
    };

    // @ts-expect-error A recipe absent from the literal theme must not enter the facade.
    const unknownRecipe: UIStyleForTheme<typeof themeWithRecipe> = { recipe: "missing" };
    // @ts-expect-error Unknown utility tokens remain rejected in theme-specialized arrays.
    const unknownUtility: UIStyleForTheme<typeof themeWithRecipe> = { utilities: ["hover:crad"] };

    expect(style.recipe).toBe("card");
    expect(style.utilities).toEqual(["hover:card", "fg-primary"]);
    expect(unknownRecipe).toEqual({ recipe: "missing" });
    expect(unknownUtility).toEqual({ utilities: ["hover:crad"] });
  });

  it("keeps custom component calls exact even when props come from a variable", () => {
    const exactText: UIComponent<TextProps> = Text;
    const valid = { text: "ready" };
    const element = exactText(valid);
    const factoryElement = jsx(Text, valid);
    const composedElement = exactText({
      className: cx("row gap-1", "fg-accent", [false, "p-1"]),
      text: "styled",
    });
    const typo = { text: "ready", texxt: "typo" };

    // @ts-expect-error Exact component contracts reject unknown variable keys.
    exactText(typo);
    // @ts-expect-error JSX factories preserve the component's exact prop shape.
    jsx(Text, typo);

    expect(element.props.text).toBe("ready");
    expect(factoryElement.props.text).toBe("ready");
    expect(composedElement.props.className).toBe("row gap-1 fg-accent p-1");
  });
});
