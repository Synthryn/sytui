import { describe, expect, it } from "vitest";

import { parseCssStylesheet, type CssStyleRule } from "../../src/spec/index.ts";

import {
  DEFAULT_THEME,
  StyleCompiler,
  compileStyle,
  type StyleCompilation,
  type StyleTheme,
} from "../../src/core/style.ts";
import { resolveStyleCascadeIntegration } from "../../src/core/style-cascade-integration.ts";
import { nativeBackgroundTraceFor } from "../../src/core/native-background-trace-private.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>): StyleCompilation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function trace(compilation: StyleCompilation): string | null {
  const value = nativeBackgroundTraceFor(compilation);
  if (value === undefined) throw new Error("compiler background trace is missing");
  return value;
}

function requireCssRule(source: string): CssStyleRule {
  const stylesheet = parseCssStylesheet(source);
  if (!stylesheet.ok) throw new Error(stylesheet.error.message);
  const rule = stylesheet.value.rules[0];
  if (rule?.kind !== "style-rule") throw new Error("CSS background rule is missing");
  return rule;
}

describe("effective native background compiler trace", () => {
  it("records only active selected and focus background utilities before NO_COLOR lowering", () => {
    const inactive = requireCompilation(
      compileStyle({
        className: "selected:bg-selection focus:bg-default",
        state: { selected: false, focus: false },
        environment: { noColor: true },
      }),
    );
    const selected = requireCompilation(
      compileStyle({
        className: "selected:bg-selection focus:bg-default",
        state: { selected: true, focus: false },
        environment: { noColor: true },
      }),
    );
    const focused = requireCompilation(
      compileStyle({
        className: "selected:bg-selection focus:bg-default",
        state: { selected: false, focus: true },
        environment: { noColor: true },
      }),
    );

    expect(inactive.style.paint.background).toBe("default");
    expect(trace(inactive)).toBeNull();
    expect(selected.style.paint.background).toBe("default");
    expect(trace(selected)).toBe("selection");
    expect(focused.style.paint.background).toBe("default");
    expect(trace(focused)).toBeTruthy();
  });

  it("keeps active color fills distinct from absent and non-color utilities", () => {
    const absent = requireCompilation(compileStyle({ className: "bold" }));
    const noColor = requireCompilation(
      compileStyle({ className: "bg-red", environment: { noColor: true } }),
    );
    const truecolor = requireCompilation(compileStyle({ className: "bg-red" }));

    expect(trace(absent)).toBeNull();
    expect(noColor.style.paint.background).toBe("default");
    // `red` names the ANSI16 slot, as it does in the Rust compilers.
    expect(trace(noColor)).toBe("red");
    expect(trace(truecolor)).toBe("red");
    expect(truecolor.style.paint.background).toBe("red");
  });

  it("records arbitrary background utilities before monochrome paint lowering", () => {
    const noColor = requireCompilation(
      compileStyle({ className: "[background-color:#ff0000]", environment: { noColor: true } }),
    );

    expect(noColor.style.paint.background).toBe("default");
    expect(trace(noColor)).toBe("#ff0000");
  });

  it("preserves explicit default, transparent, inherit, and final inline cascade writes", () => {
    const authored = (background: string): string | null =>
      trace(
        requireCompilation(
          compileStyle({
            className: "bg-red",
            style: { paint: { background } },
            environment: { noColor: true },
          }),
        ),
      );

    expect(authored("default")).toBe("default");
    expect(authored("transparent")).toBe("transparent");
    expect(authored("inherit")).toBe("inherit");
    const transparentUtility = requireCompilation(
      compileStyle({ className: "bg-transparent", environment: { noColor: true } }),
    );
    expect(transparentUtility.style.paint.background).toBe("default");
    expect(trace(transparentUtility)).toBe("transparent");
    expect(
      trace(
        requireCompilation(
          compileStyle({
            className: "bg-red",
            inlineCss: "background-color: transparent",
            environment: { noColor: true },
          }),
        ),
      ),
    ).toBe("transparent");
  });

  it("compiles bg-inherit as CSS inheritance distinct from the legacy inherit marker", () => {
    const utility = requireCompilation(compileStyle({ className: "bg-inherit" }));
    const css = requireCompilation(compileStyle({ inlineCss: "background-color: inherit" }));
    const legacy = requireCompilation(
      compileStyle({ style: { paint: { background: "inherit" } } }),
    );

    // The fill is resolved from the parent at paint time, never substituted here.
    expect(utility.style.paint.background).toBe("default");
    expect(trace(utility)).toBe("css-inherit");
    expect(trace(css)).toBe("css-inherit");
    expect(trace(legacy)).toBe("inherit");
    expect(requireCompilation(compileStyle({ className: "bg-inherit" })).utilities).toEqual([
      "bg-inherit",
    ]);
  });

  it.each([
    [false, "red"],
    [true, "default"],
  ] as const)(
    "resolves bg-inherit and other backgrounds by source order (NO_COLOR=%s)",
    (noColor, red) => {
      const environment = { noColor };
      const after = requireCompilation(
        compileStyle({ className: "bg-red bg-inherit", environment }),
      );
      const before = requireCompilation(
        compileStyle({ className: "bg-inherit bg-red", environment }),
      );
      expect(trace(after)).toBe("css-inherit");
      expect(after.style.paint.background).toBe("default");
      expect(trace(before)).toBe("red");
      expect(before.style.paint.background).toBe(red);
      // A later opaque inline CSS color overrides the utility.
      const inline = requireCompilation(
        compileStyle({
          className: "bg-inherit",
          inlineCss: "background-color: #ff0000",
          environment,
        }),
      );
      expect(trace(inline)).toBe("truecolor:ff0000");
    },
  );

  it("rejects bg-inherit variants of other color roles with a stable diagnostic", () => {
    for (const className of ["text-inherit-x", "border-inherit-x"]) {
      expect(compileStyle({ className }).ok, className).toBe(false);
    }
  });

  it("tracks a winning CSS background over typed inherit before NO_COLOR lowering", () => {
    const input = {
      style: { paint: { background: "inherit" } },
      inlineCss: "background-color: #ff0000 !important",
    } as const;
    const winner = resolveStyleCascadeIntegration(input).get("background-color");

    expect(winner).toMatchObject({
      important: true,
      layer: "inline",
      origin: "inline",
      rawProperty: "background-color",
    });
    expect(winner).toHaveProperty("rawValue");

    const classInput = { ...input, className: "[background-color:#00ff00]" };
    const truecolor = requireCompilation(
      compileStyle({ ...classInput, environment: { colorDepth: "truecolor" } }),
    );
    const noColor = requireCompilation(
      compileStyle({ ...classInput, environment: { noColor: true } }),
    );
    const inherited = requireCompilation(
      compileStyle({ style: { paint: { background: "inherit" } }, environment: { noColor: true } }),
    );
    const inheritedCss = requireCompilation(
      compileStyle({
        style: { paint: { background: "truecolor:00ff00" } },
        inlineCss: "background-color: inherit",
        environment: { noColor: true },
      }),
    );

    expect(truecolor.style.paint.background).toBe("truecolor:ff0000");
    expect(noColor.style.paint.background).toBe("default");
    expect(trace(truecolor)).toBe("truecolor:ff0000");
    expect(trace(noColor)).toBe("truecolor:ff0000");
    expect(trace(inherited)).toBe("inherit");
    expect(trace(inheritedCss)).toBe("css-inherit");
  });

  it("keeps a matching important utility-layer CSS winner over typed inherit", () => {
    const rule = requireCssRule(".card { background-color: #00ff00 !important; }");
    const input = {
      style: { paint: { background: "inherit" } },
      matchedStylesheetRules: [{ rule, origin: "utility", layer: "utility" }],
    } as const;
    const winner = resolveStyleCascadeIntegration(input).get("background-color");

    expect(winner).toMatchObject({
      important: true,
      layer: "utility",
      origin: "utility",
      selector: ".card",
    });

    const truecolor = requireCompilation(
      compileStyle({ ...input, environment: { colorDepth: "truecolor" } }),
    );
    const noColor = requireCompilation(compileStyle({ ...input, environment: { noColor: true } }));

    expect(truecolor.style.paint.background).toBe("truecolor:00ff00");
    expect(noColor.style.paint.background).toBe("default");
    expect(trace(truecolor)).toBe("truecolor:00ff00");
    expect(trace(noColor)).toBe("truecolor:00ff00");
  });

  describe.each([false, true])("CSS background intent with NO_COLOR=%s", (noColor) => {
    const red = noColor ? "default" : "truecolor:ff0000";
    const green = noColor ? "default" : "truecolor:00ff00";
    const transparent = noColor ? "default" : "transparent";
    it.each([
      "background-color: inherit",
      "background-color: var(--missing, inherit)",
      "--background: var(--missing, inherit); background-color: var(--background)",
      "background-color: var(--missing, var(--other, inherit))",
    ])("preserves the substituted inheritance intent of %s", (inlineCss) => {
      const compilation = requireCompilation(
        compileStyle({
          inlineCss,
          style: { paint: { background: "truecolor:00ff00" } },
          environment: { noColor, colorDepth: "truecolor" },
        }),
      );

      expect(compilation.style.paint.background).toBe("default");
      expect(trace(compilation)).toBe("css-inherit");
    });

    it.each([
      [
        "background-color: var(--missing, inherit); background-color: #ff0000",
        "truecolor:ff0000",
        red,
      ],
      [
        "background-color: var(--missing, inherit); background-color: default !important",
        "default",
        "default",
      ],
      [
        "background-color: var(--missing, inherit) !important; background-color: #ff0000",
        "css-inherit",
        "default",
      ],
      [
        "--background: #00ff00; background-color: var(--background, inherit) !important",
        "truecolor:00ff00",
        green,
      ],
      ["background-color: var(--missing)", "default", "default"],
      ["background-color: var(--missing, transparent)", "transparent", transparent],
    ])("traces only the applied winner of %s", (inlineCss, expected, expectedBackground) => {
      const compilation = requireCompilation(
        compileStyle({
          inlineCss,
          style: { paint: { background: "inherit" } },
          environment: { noColor, colorDepth: "truecolor" },
        }),
      );

      expect(trace(compilation)).toBe(expected);
      expect(compilation.style.paint.background).toBe(expectedBackground);
    });

    it("preserves absence when only unrelated variables and foreground declarations apply", () => {
      const compilation = requireCompilation(
        compileStyle({
          inlineCss: "--background: var(--missing, inherit); color: red",
          environment: { noColor },
        }),
      );

      expect(trace(compilation)).toBeNull();
    });

    it("traces parsed and typed stylesheet inheritance winners over inline colors", () => {
      const rule = requireCssRule(
        ".card { background-color: var(--missing, inherit) !important; }",
      );
      const inputs = [
        { matchedStylesheetRules: [{ rule, origin: "utility", layer: "utility" }] },
        {
          matchedStylesheetRules: [
            {
              selector: ".card",
              declarations: [{ property: "background-color", value: "inherit", important: true }],
            },
          ],
        },
      ] as const;

      for (const input of inputs) {
        const compilation = requireCompilation(
          compileStyle({
            ...input,
            style: { paint: { background: "truecolor:ff0000" } },
            environment: { noColor },
          }),
        );

        expect(compilation.style.paint.background).toBe("default");
        expect(trace(compilation)).toBe("css-inherit");
      }
    });
  });

  it("tracks effective recipe base, compound, and duplicate-name writes", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "native-background-trace-recipe",
      recipes: {
        ...DEFAULT_THEME.recipes,
        trace: {
          base: { paint: { background: "surface" } },
          variants: [
            {
              name: "shared",
              when: { state: { selected: true } },
              style: { paint: { background: "accent" } },
            },
            {
              name: "shared",
              when: { state: { focus: true } },
              style: { paint: { background: "default" } },
            },
          ],
          compoundVariants: [
            {
              name: "shared",
              when: { state: { selected: true, focus: true } },
              style: { paint: { background: "transparent" } },
            },
          ],
        },
      },
    };
    const compileRecipe = (state: { readonly focus: boolean; readonly selected: boolean }) =>
      requireCompilation(
        compileStyle({
          recipe: "trace",
          theme,
          state,
          environment: { noColor: true },
        }),
      );

    const base = compileRecipe({ focus: false, selected: false });
    const selected = compileRecipe({ focus: false, selected: true });
    const compound = compileRecipe({ focus: true, selected: true });
    expect(base.appliedVariants).toEqual([]);
    expect(selected.appliedVariants).toEqual(["shared"]);
    expect(compound.appliedVariants).toEqual(["shared", "shared", "shared"]);
    expect(trace(base)).toBe("surface");
    expect(trace(selected)).toBe("accent");
    expect(trace(compound)).toBe("transparent");
  });

  it("keeps traces attached to cached compilations and compiler resets", () => {
    const compiler = new StyleCompiler();
    const input = {
      className: "selected:bg-selection",
      state: { selected: true },
      environment: { noColor: true },
    } as const;
    const first = requireCompilation(compiler.compile(input));
    const firstAgain = requireCompilation(compiler.compile(input));

    expect(firstAgain).toBe(first);
    expect(trace(firstAgain)).toBe("selection");

    compiler.clear();
    const afterClear = requireCompilation(compiler.compile(input));
    expect(afterClear).not.toBe(first);
    expect(trace(afterClear)).toBe("selection");
  });

  it("distinguishes a foreign or cloned compilation from traced absence", () => {
    const compilation = requireCompilation(compileStyle({ className: "bold" }));
    expect(nativeBackgroundTraceFor({ ...compilation })).toBeUndefined();
  });
});
