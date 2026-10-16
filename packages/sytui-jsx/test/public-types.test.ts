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
  type UICommonProps,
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

function checkStyleAuthoringTypes(): void {
  {
    const arbitraryClassName: string = "vendor:card not-a-built-in-utility";
    const longClassName: string =
      "row gap-1 p-1 bg-surface fg-text border-border opacity-50 rounded-md custom-token another-token";
    const dynamicClassName = ["row", "gap-1", `theme-${literalTheme.id}`, "hover:custom"].join(" ");
    const directProps: UICommonProps = { className: arbitraryClassName };
    const longProps: UICommonProps = { className: longClassName };
    const themedProps: UICommonPropsForTheme<typeof literalTheme> = {
      className: dynamicClassName,
    };
    void [arbitraryClassName, longClassName, dynamicClassName, directProps, longProps, themedProps];
  }

  {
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

    // Runtime compilation remains authoritative for utility support.
    const unsupportedLogicalPadding: StyleClassName = "ps-1";
    const unsupportedLogicalPaddingEnd: StyleClassName = "pe-1";
    const unsupportedCornerRadius: StyleClassName = "rounded-t-xl";
    void [
      utilityClassNames,
      unsupportedLogicalPadding,
      unsupportedLogicalPaddingEnd,
      unsupportedCornerRadius,
    ];
  }

  {
    const misspelledUtility: StyleClassName = "roow";
    const misspelledToken: StyleClassName = "fg-acccent";
    const misspelledLaterToken: StyleClassName = "row gap-1 roow";
    void [misspelledUtility, misspelledToken, misspelledLaterToken];
  }

  {
    // @ts-expect-error A token separator belongs to the utility grammar, not a token name.
    const invalidToken: StyleUtilityToken<"brand:light"> = "fg-brand:light";
    const invalidAlias: StyleClassName<UIStyleTokenName, "card:compact"> = "card:compact";
    void [invalidToken, invalidAlias];
  }

  {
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
    const unknownUtility: UIStyleForTheme<typeof themeWithRecipe> = { utilities: ["hover:crad"] };
    void [themeWithRecipe, style, unknownRecipe, unknownUtility];
  }
}
void checkStyleAuthoringTypes;

describe("JSX style authoring types", () => {
  it("keeps compatibility class-name aliases open to arbitrary strings", () => {
    const className: StyleClassName = "row gap-1";
    const longerClassName: StyleClassName = "col gap-1 bg-canvas";
    const arbitraryClassName: StyleClassName = "vendor:card not-a-built-in-utility";
    const parameterizedClassName: StyleClassName<UIStyleTokenName, "card:compact"> = "card:compact";
    const themedClassName: StyleClassNameForTheme<typeof literalTheme> = `theme-${literalTheme.id}`;
    const longClassName = cx("row gap-1", "p-1", "bg-surface", "fg-text", "border-border");
    const customThemeUtility: StyleUtilityToken<"brand"> = "fg-brand";
    const element = Text({ text: "ready" });

    expect(element.props.text).toBe("ready");
    expect(longClassName).toBe("row gap-1 p-1 bg-surface fg-text border-border");
    void [
      className,
      longerClassName,
      arbitraryClassName,
      parameterizedClassName,
      themedClassName,
      customThemeUtility,
    ];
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

  it("keeps themed class-name aliases compatible with arbitrary strings", () => {
    const className: StyleClassNameForTheme<typeof literalTheme> = "card fg-primary";
    const tripleClassName: StyleClassNameForTheme<typeof literalTheme> = "col gap-1 card";
    const compoundAlias = cx("focus:mouse:card", "fg-primary");
    const common: UICommonPropsForTheme<typeof literalTheme> = {
      className: "card fg-brand",
    };

    const misspelledAlias: StyleClassNameForTheme<typeof literalTheme> = "crad";
    const tokenAliasUtility: StyleClassNameForTheme<typeof literalTheme> = "primary";

    expect(compoundAlias).toBe("focus:mouse:card fg-primary");
    void [className, tripleClassName, common, misspelledAlias, tokenAliasUtility];
  });

  it("binds catalogue shapes to a literal theme through an explicit type path", () => {
    const element = themedText({ className: "card fg-brand", text: "ready" });

    expect(element.props.className).toBe("card fg-brand");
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
