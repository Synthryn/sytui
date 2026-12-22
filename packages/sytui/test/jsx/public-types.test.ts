import { omitUndefinedFor } from "../../src/runtime/optional.ts";
import { describe, expect, it } from "vitest";
import { defineTheme } from "../../src/core/style-dx.ts";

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
  type UIStyleTokenName,
} from "../../src/jsx/index.ts";

const literalTheme = defineTheme({
  id: "literal-theme",
  mode: "dark",
  colorDepth: "truecolor",
  tokens: { surface: "surface", brand: "brand" },
  tokenAliases: { primary: "brand" },
  utilityAliases: { card: "bg-brand" },
  glyphs: {},
});

type ThemedText = UIComponentForTheme<typeof Text, typeof literalTheme>;
const themedText: ThemedText = (props) =>
  Text(
    omitUndefinedFor<TextProps>({
      ...props,
      className: props.className === undefined ? undefined : cx(props.className),
    }),
  );

function composePossiblyWhitespace(first: " " | "row"): ComposedClassName | undefined {
  return cx(first);
}

describe("JSX style authoring types", () => {
  it("keeps compatibility class-name aliases open to arbitrary strings", () => {
    const className: StyleClassName = "row gap-1";
    const longerClassName: StyleClassName = "col gap-1 bg-canvas";
    const arbitraryClassName: StyleClassName = "vendor:card not-a-built-in-utility";
    const commonProps: UICommonProps = { className: `theme-${literalTheme.id} hover:custom` };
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
      commonProps,
      parameterizedClassName,
      themedClassName,
      customThemeUtility,
    ];
  });

  it("marks compositions with a present first value as non-optional", () => {
    const composed: ComposedClassName = cx("row", false, [undefined, "gap-1"]);
    const maybeComposed: ComposedClassName | undefined = cx(false, undefined);

    const maybeWhitespace = composePossiblyWhitespace(" ");

    expect(composed).toBe("row gap-1");
    expect(maybeComposed).toBeUndefined();
    expect(cx(" \t\n")).toBeUndefined();
    expect(cx("")).toBeUndefined();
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

    expect(element.props.text).toBe("ready");
    expect(factoryElement.props.text).toBe("ready");
    expect(composedElement.props.className).toBe("row gap-1 fg-accent p-1");
  });
});
