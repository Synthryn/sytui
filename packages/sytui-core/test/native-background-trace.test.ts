import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME,
  StyleCompiler,
  compileStyle,
  type StyleCompilation,
  type StyleTheme,
} from "../src/style.ts";
import { nativeBackgroundTraceFor } from "../src/native-background-trace-private.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>): StyleCompilation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function trace(compilation: StyleCompilation): string | null {
  const value = nativeBackgroundTraceFor(compilation);
  if (value === undefined) throw new Error("compiler background trace is missing");
  return value;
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
    expect(trace(noColor)).toBe("truecolor:ff0000");
    expect(trace(truecolor)).toBe("truecolor:ff0000");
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
