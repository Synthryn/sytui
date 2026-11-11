import { emitPropertyMap } from "../../src/jsx/mutation-batching.ts";
import type { SliceMutation } from "../../src/jsx/mutation-slice.ts";
import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, compileStyle, type StyleTheme } from "../../src/core/index.ts";

import { createElement } from "../../src/jsx/elements.ts";
import { createNativeBackgroundIntentResolver } from "../../src/jsx/native-background-intent.ts";
import { StyleRetention } from "../../src/jsx/style-retention.ts";

function styleValue(
  styles: ReadonlyMap<string, { readonly kind: string; readonly value: unknown }>,
  name: string,
): unknown {
  return styles.get(name)?.value;
}

function requireCompilation(result: ReturnType<typeof compileStyle>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("resolved JSX style retention", () => {
  it("retains the native motion artifact beside scalar host styles", () => {
    const artifact = {
      policy: "full" as const,
      transitions: [],
      keyframes: [],
      animations: [],
      diagnostics: [],
    };
    const retention = new StyleRetention({
      motionAuthoring: {
        compile(input) {
          expect(input).toMatchObject({
            policy: "full",
            transitions: [
              {
                properties: ["opacity"],
                timing: { durationMs: 200, delayMs: 0, easing: "ease-out" },
              },
            ],
          });
          return artifact;
        },
      },
    });
    const element = createElement("text", {
      className: "transition-opacity duration-200 ease-out",
      text: "motion",
    });

    retention.resolve(element);
    expect(retention.resolveMotion(element)).toBe(artifact);
  });

  it("retains the complete default style before compacting host values", () => {
    const retention = new StyleRetention();
    const element = createElement("text", { text: "default" });
    const resolved = retention.resolve(element);

    expect(styleValue(resolved, "direction")).toBe("column");
    expect(styleValue(resolved, "width")).toBe("auto");
    expect(styleValue(resolved, "height")).toBe("auto");
    expect(styleValue(resolved, "foreground")).toBe("default");
    expect(styleValue(resolved, "background")).toBe("default");
    expect(styleValue(resolved, "pointerEvents")).toBe("auto");
    expect(retention.resolveForHost(element)).toEqual(new Map());
  });

  it("leaves class default-background intent to native class compilation", () => {
    const retention = new StyleRetention();
    const unrelatedClass = createElement("text", { className: "bold", text: "transparent" });
    const defaultClass = createElement("text", { className: "bg-default", text: "opaque" });
    const explicitDefault = createElement("text", {
      className: "bold",
      style: { paint: { background: "default" } },
      text: "explicit",
    });
    const explicitInherit = createElement("text", {
      className: "bold",
      style: { paint: { background: "inherit" } },
      text: "inherited",
    });

    expect(styleValue(retention.resolveForHost(unrelatedClass), "background")).toBeUndefined();
    expect(styleValue(retention.resolveForHost(defaultClass), "background")).toBe("default");
    expect(styleValue(retention.resolveForHost(explicitDefault), "background")).toBe("default");
    expect(styleValue(retention.resolveForHost(explicitInherit), "background")).toBe("inherit");
  });

  it("retains CSS background inheritance as its own literal, distinct from the legacy marker", () => {
    const retention = new StyleRetention();
    const background = (props: Record<string, unknown>) =>
      styleValue(
        retention.resolveForHost(createElement("text", { text: "inherit", ...props })),
        "background",
      );

    expect(background({ className: "bg-inherit" })).toBe("css-inherit");
    expect(background({ className: "bg-red bg-inherit" })).toBe("css-inherit");
    expect(background({ className: "bg-inherit bg-red" })).toBe("red");
    expect(
      background({ className: "bg-inherit", style: { paint: { background: "inherit" } } }),
    ).toBe("inherit");
    // NO_COLOR drops colors, not the request to inherit the parent's (possibly default) fill.
    const noColor = new StyleRetention({ styleEnvironment: { noColor: true } });
    expect(
      styleValue(
        noColor.resolveForHost(createElement("text", { text: "x", className: "bg-inherit" })),
        "background",
      ),
    ).toBe("css-inherit");
  });

  it("preserves validated unprefixed paint utilities in NO_COLOR without promoting unrelated styles", () => {
    const retention = new StyleRetention({ styleEnvironment: { noColor: true } });
    const red = createElement("text", { className: "bg-red", text: "opaque" });
    const arbitraryRed = createElement("text", {
      className: "[background-color:#ff0000]",
      text: "opaque",
    });
    const bold = createElement("text", { className: "bold", text: "transparent" });
    const unsupportedOpacity = createElement("text", {
      className: "bg-opacity-50",
      text: "unsupported",
    });

    expect(styleValue(retention.resolveForHost(red), "background")).toBe("default");
    expect(styleValue(retention.resolveForHost(arbitraryRed), "background")).toBe("default");
    expect(styleValue(retention.resolveForHost(bold), "background")).toBeUndefined();
    // D-10: unsupported utility tokens are dropped, not fatal, and promote nothing.
    expect(styleValue(retention.resolveForHost(unsupportedOpacity), "background")).toBeUndefined();
  });

  it("retains recipe background provenance without promoting unrelated recipe defaults", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "style-retention-background-provenance",
      recipes: {
        ...DEFAULT_THEME.recipes,
        "text-only": { base: { paint: { emphasis: ["bold"] } } },
        "opaque-default": { base: { paint: { background: "default" } } },
        surface: { base: { paint: { background: "surface" } } },
      },
    };
    const retention = new StyleRetention({ theme, styleEnvironment: { noColor: true } });

    expect(
      styleValue(
        retention.resolveForHost(
          createElement("text", { style: { recipe: "text-only" }, text: "transparent" }),
        ),
        "background",
      ),
    ).toBeUndefined();
    expect(
      styleValue(
        retention.resolveForHost(
          createElement("text", { style: { recipe: "opaque-default" }, text: "default" }),
        ),
        "background",
      ),
    ).toBe("default");
    expect(
      styleValue(
        retention.resolveForHost(
          createElement("text", { style: { recipe: "surface" }, text: "monochrome" }),
        ),
        "background",
      ),
    ).toBe("default");
  });

  it("uses compiler traces for recipe backgrounds with duplicate identities", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "style-retention-ambiguous-background",
      recipes: {
        ...DEFAULT_THEME.recipes,
        ambiguous: {
          variants: [
            {
              name: "shared",
              when: { conditions: ["inactive"] },
              style: { paint: { background: "surface" } },
            },
          ],
          compoundVariants: [
            {
              name: "shared",
              when: { conditions: ["active"] },
              style: { paint: { background: "default" } },
            },
          ],
        },
      },
    };
    const retention = new StyleRetention({ theme, styleEnvironment: { noColor: true } });
    const element = createElement("text", {
      style: { recipe: "ambiguous", conditions: ["active"] },
      text: "ambiguous",
    });

    expect(styleValue(retention.resolveForHost(element), "background")).toBe("default");
  });

  it("preserves the raw class path and resolves only effective conditional fills", () => {
    const retention = new StyleRetention({ styleEnvironment: { noColor: true } });
    const rawDefaultClass = createElement("text", {
      className: "bg-default",
      text: "raw class",
    });
    expect(
      styleValue(retention.resolveForHost(rawDefaultClass, undefined, false), "background"),
    ).toBeUndefined();

    const selectedFill = createElement("text", { className: "selected:bg-selection" });
    const focusedFill = createElement("text", { className: "focus:bg-default" });
    const inactive = {
      active: false,
      disabled: false,
      focus: false,
      focusWithin: false,
      selected: false,
    };

    expect(
      styleValue(retention.resolveForHost(selectedFill, inactive), "background"),
    ).toBeUndefined();
    expect(
      styleValue(
        retention.resolveForHost(selectedFill, { ...inactive, selected: true }),
        "background",
      ),
    ).toBe("default");
    expect(
      styleValue(retention.resolveForHost(focusedFill, inactive), "background"),
    ).toBeUndefined();
    expect(
      styleValue(retention.resolveForHost(focusedFill, { ...inactive, focus: true }), "background"),
    ).toBe("default");
  });

  it("fails closed when a default-background compilation has no private trace", () => {
    const compiled = requireCompilation(
      compileStyle({
        className: "selected:bg-selection",
        state: { selected: true },
        environment: { noColor: true },
      }),
    );
    const resolver = createNativeBackgroundIntentResolver();

    expect(() => resolver(undefined, Object.freeze({ ...compiled }))).toThrowError(
      /a foreign or cloned style compilation/u,
    );
    expect(resolver({ paint: { background: "transparent" } }, Object.freeze({ ...compiled }))).toBe(
      "transparent",
    );
  });

  it.each([
    [false, undefined],
    [true, "default"],
  ] as const)(
    "projects substituted CSS background intent with NO_COLOR=%s",
    (noColor, expectedFill) => {
      const resolver = createNativeBackgroundIntentResolver();
      const input = {
        style: { paint: { background: "truecolor:00ff00" } },
        environment: { noColor, colorDepth: "truecolor" },
      } as const;
      for (const inlineCss of [
        "background-color: inherit",
        "background-color: var(--missing, inherit)",
        "--background: var(--missing, inherit); background-color: var(--background)",
        "background-color: var(--missing, var(--other, inherit))",
      ]) {
        const inherited = requireCompilation(compileStyle({ ...input, inlineCss }));
        const filled = requireCompilation(
          compileStyle({
            ...input,
            inlineCss: `${inlineCss}; background-color: #ff0000 !important`,
          }),
        );

        expect(resolver(input.style, inherited)).toBe("css-inherit");
        expect(resolver(input.style, filled)).toBe(expectedFill);
      }
      const absent = requireCompilation(
        compileStyle({
          inlineCss: "--background: var(--missing, inherit); color: red",
          environment: { noColor },
        }),
      );
      expect(resolver(undefined, absent)).toBeUndefined();
    },
  );

  it("applies theme recipes, utilities, and explicit style in cascade order", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "style-retention-cascade",
      tokens: { ...DEFAULT_THEME.tokens, brand: "red" },
      utilityAliases: { card: "bg-brand p-2" },
      recipes: {
        badge: {
          base: { layout: { gap: 1 }, paint: { background: "surface", foreground: "muted" } },
          variants: [
            {
              when: { conditions: ["compact"] },
              style: { layout: { gap: 3 }, paint: { foreground: "accent" } },
            },
          ],
        },
      },
    };
    const retention = new StyleRetention({ theme });
    const element = createElement("text", {
      className: "card",
      style: {
        conditions: ["compact"],
        paint: { border: "brand", foreground: "text" },
        recipe: "badge",
      },
      text: "badge",
    });
    const resolved = retention.resolve(element);

    expect(styleValue(resolved, "background")).toBe("red");
    expect(styleValue(resolved, "foreground")).toBe("dark-text");
    expect(styleValue(resolved, "border")).toBe("red");
    expect(styleValue(resolved, "gap")).toBe(3n);
    expect(styleValue(resolved, "padding")).toBe(2n);
  });

  it("invalidates cached recipes when the theme changes", () => {
    const tokens: Record<string, string> = { ...DEFAULT_THEME.tokens, brand: "red" };
    const theme: StyleTheme = { ...DEFAULT_THEME, id: "style-retention-invalidation", tokens };
    const retention = new StyleRetention({ theme });
    const element = createElement("text", {
      style: { paint: { foreground: "brand" } },
      text: "invalidate",
    });

    const first = retention.resolve(element);
    tokens.brand = "green";
    const second = retention.resolve(element);

    expect(styleValue(first, "foreground")).toBe("red");
    expect(styleValue(second, "foreground")).toBe("green");
    expect(second).not.toBe(first);
    expect(retention.size).toBe(2);
  });

  it("keeps monochrome lowering and terminal capability in the cache key", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "style-retention-monochrome",
      tokens: { ...DEFAULT_THEME.tokens, brand: "truecolor:ff0000" },
    };
    const environment: { ascii: boolean; noColor: boolean } = { ascii: true, noColor: true };
    const retention = new StyleRetention({ theme, styleEnvironment: environment });
    const element = createElement("text", {
      style: { paint: { emphasis: ["bold"], foreground: "brand" } },
      text: "mono",
    });

    const monochrome = retention.resolve(element);
    environment.noColor = false;
    const colored = retention.resolve(element);

    expect(styleValue(monochrome, "foreground")).toBe("default");
    expect(styleValue(monochrome, "glyphProfile")).toBe("ascii");
    expect(styleValue(colored, "foreground")).toBe("truecolor:ff0000");
    expect(colored).not.toBe(monochrome);
    expect(retention.size).toBe(2);
  });

  it("reuses a bounded compilation for identical authoring state", () => {
    const retention = new StyleRetention({
      maxCacheEntries: 1,
      styleEnvironment: { noColor: true },
    });
    const element = createElement("text", {
      className: "selected:bg-selection",
      text: "cache",
    });
    const state = {
      active: false,
      disabled: false,
      focus: false,
      focusWithin: false,
      selected: true,
    } as const;

    const first = retention.resolve(element, state);
    const second = retention.resolve(element, state);

    expect(second).toBe(first);
    expect(styleValue(retention.resolveForHost(element, state), "background")).toBe("default");
    expect(retention.size).toBe(1);
    retention.clear();
    expect(retention.size).toBe(0);
    expect(styleValue(retention.resolveForHost(element, state), "background")).toBe("default");
  });

  it("retains rich paint values in typed native transport", () => {
    const retention = new StyleRetention();
    const element = createElement("text", {
      text: "rich",
      style: {
        paint: {
          radius: 3,
          opacity: 0.5,
          gradient: {
            stops: [
              { position: 0, color: "surface" },
              { position: 10_000, color: "accent" },
            ],
          },
          shadow: {
            offset: { x: 1, y: -2 },
            blurRadius: 0,
            spread: 0,
            color: "accent",
          },
        },
      },
    });

    const resolved = retention.resolveForHost(element);
    expect(styleValue(resolved, "radius")).toBe(3n);
    expect(styleValue(resolved, "opacity")).toBe(128n);
    expect(resolved.get("gradient")).toEqual({
      kind: "gradient",
      value: {
        stops: [
          { position: 0, color: { kind: "ansi16", index: 0 } },
          { position: 10000, color: { kind: "ansi16", index: 6 } },
        ],
      },
    });
    expect(resolved.get("shadow")).toEqual({
      kind: "shadow",
      value: {
        offset: { x: 1, y: -2 },
        blurRadius: 0,
        spread: 0,
        color: { kind: "ansi16", index: 6 },
      },
    });

    const ansi16 = new StyleRetention({ styleEnvironment: { colorDepth: "ansi16" } });
    expect(styleValue(ansi16.resolve(element), "gradient")).toEqual({
      stops: [
        { position: 0, color: { kind: "ansi16", index: 0 } },
        { position: 10000, color: { kind: "ansi16", index: 6 } },
      ],
    });
  });

  it("sends a gradient direction beside its stops and removes it with the direction", () => {
    const retention = new StyleRetention();
    const handle = { session: 1n, node: 1n, generation: 1n };
    const stops = [
      { position: 0, color: "surface" },
      { position: 10_000, color: "accent" },
    ];
    const directed = retention.resolveForHost(
      createElement("view", { style: { paint: { gradient: { stops, direction: "to right" } } } }),
    );
    expect(directed.get("gradientDirection")).toEqual({ kind: "text", value: "to right" });

    const operations: SliceMutation[] = [];
    const undirected = retention.resolveForHost(
      createElement("view", { style: { paint: { gradient: { stops } } } }),
    );
    emitPropertyMap(handle, undirected, directed, "style", operations);
    expect(operations).toEqual([{ kind: "remove-style", handle, name: "gradientDirection" }]);
  });

  it("marks an inset shadow beside the shadow payload", () => {
    const retention = new StyleRetention();
    const shadow = { offset: { x: 0, y: 2 }, blurRadius: 4, spread: 0, color: "accent" };
    const inset = retention.resolveForHost(
      createElement("view", { style: { paint: { shadow: { ...shadow, inset: true } } } }),
    );
    expect(inset.get("shadowInset")).toEqual({ kind: "bool", value: true });
    const outer = retention.resolveForHost(createElement("view", { style: { paint: { shadow } } }));
    expect(outer.has("shadowInset")).toBe(false);
  });

  it("sends authored typography beside the cell bold and italic degradation", () => {
    const retention = new StyleRetention();
    const styled = retention.resolveForHost(
      createElement("text", {
        text: "display",
        style: { utilities: "font-semibold font-mono italic text-3xl" },
      }),
    );
    expect(styled.get("fontWeight")).toEqual({ kind: "integer", value: 600n });
    expect(styled.get("fontFamily")).toEqual({ kind: "text", value: "mono" });
    expect(styled.get("fontSize")).toEqual({ kind: "integer", value: 3n });
    expect(styled.get("emphasis")).toEqual({ kind: "text", value: "bold italic" });

    const plain = retention.resolveForHost(
      createElement("text", { text: "body", style: { utilities: "font-normal text-base" } }),
    );
    expect([...plain.keys()].filter((key) => key.startsWith("font"))).toEqual([]);
  });

  it("sends only the overridden corner radii beside the shared radius", () => {
    const retention = new StyleRetention();
    const handle = { session: 1n, node: 1n, generation: 1n };
    const cornered = retention.resolveForHost(
      createElement("view", { className: "rounded-lg rounded-tl-none rounded-b-xl" }),
    );
    expect(cornered.get("radius")).toEqual({ kind: "integer", value: 8n });
    expect(cornered.get("radiusTopLeft")).toEqual({ kind: "integer", value: 0n });
    expect(cornered.get("radiusBottomRight")).toEqual({ kind: "integer", value: 12n });
    expect(cornered.get("radiusBottomLeft")).toEqual({ kind: "integer", value: 12n });
    expect(cornered.has("radiusTopRight")).toBe(false);

    const authored = retention.resolveForHost(
      createElement("view", { style: { paint: { radius: 4, cornerRadii: { topRight: 0 } } } }),
    );
    expect(authored.get("radiusTopRight")).toEqual({ kind: "integer", value: 0n });

    const operations: SliceMutation[] = [];
    const uniform = retention.resolveForHost(createElement("view", { className: "rounded-lg" }));
    emitPropertyMap(handle, uniform, cornered, "style", operations);
    expect(operations).toHaveLength(3);
    expect(operations).toEqual(
      expect.arrayContaining(
        ["radiusTopLeft", "radiusBottomRight", "radiusBottomLeft"].map((name) => ({
          kind: "remove-style",
          handle,
          name,
        })),
      ),
    );
  });

  it("sends a radial gradient shape beside its stops", () => {
    const retention = new StyleRetention();
    const radial = retention.resolveForHost(
      createElement("view", {
        style: { paint: { gradient: { stops: [{ position: 0, color: "red" }], shape: "radial" } } },
      }),
    );
    expect(radial.get("gradientShape")).toEqual({ kind: "text", value: "radial" });
    expect(() =>
      retention.resolveForHost(
        createElement("view", {
          style: {
            paint: { gradient: { stops: [{ position: 0, color: "red" }], shape: "conic" } },
          },
        }),
      ),
    ).toThrow(/shape/u);
  });

  it("rejects a gradient direction the renderer cannot draw", () => {
    const retention = new StyleRetention();
    for (const direction of ["to middle", "45 deg", "1.5deg"]) {
      expect(() =>
        retention.resolveForHost(
          createElement("view", {
            style: { paint: { gradient: { stops: [{ position: 0, color: "red" }], direction } } },
          }),
        ),
      ).toThrow(/direction/u);
    }
  });

  it("retains canonical border widths as physical native style edges", () => {
    const retention = new StyleRetention();
    const element = createElement("text", {
      className: "border-2 border-x-4 border-t-8 border-accent",
      text: "border",
    });

    const resolved = retention.resolveForHost(element);
    expect(styleValue(resolved, "border")).toBe("dark-accent");
    expect(styleValue(resolved, "borderWidth")).toBe(2n);
    expect(styleValue(resolved, "borderTopWidth")).toBe(8n);
    expect(styleValue(resolved, "borderRightWidth")).toBe(4n);
    expect(styleValue(resolved, "borderBottomWidth")).toBe(2n);
    expect(styleValue(resolved, "borderLeftWidth")).toBe(4n);
  });

  it("bridges authored numeric border widths without arbitrary CSS lengths", () => {
    const retention = new StyleRetention();
    const element = createElement("text", {
      text: "border",
      style: {
        paint: { borderWidth: 0, borderTopWidth: 2, borderRightWidth: 4 },
      },
    });

    const resolved = retention.resolveForHost(element);
    expect(styleValue(resolved, "borderWidth")).toBe(0n);
    expect(styleValue(resolved, "borderTopWidth")).toBe(2n);
    expect(styleValue(resolved, "borderRightWidth")).toBe(4n);
  });

  it("preserves an explicit zero width instead of falling back to color defaults", () => {
    const retention = new StyleRetention();
    const element = createElement("text", {
      className: "border-accent border-0",
      text: "border",
    });

    const resolved = retention.resolveForHost(element);
    expect(styleValue(resolved, "border")).toBe("dark-accent");
    expect(styleValue(resolved, "borderWidth")).toBe(0n);
    expect(styleValue(resolved, "borderTopWidth")).toBe(0n);
  });

  it("fails closed for malformed rich JSX paint values", () => {
    const retention = new StyleRetention();
    const element = createElement("text", {
      text: "invalid",
      style: { paint: { opacity: 2 } },
    });

    expect(() => retention.resolve(element)).toThrow("style retention failed");
  });
  it("preserves resolved rich identities, duplicate stops and signed shadow geometry", () => {
    const element = createElement("text", {
      text: "rich",
      style: {
        paint: {
          gradient: {
            stops: [
              { position: 0, color: "bright-blue" },
              { position: 0, color: "ansi256:200" },
              { position: 10000, color: "#123456" },
            ],
          },
          shadow: { offset: { x: -2, y: 1 }, blurRadius: 3, spread: 4, color: "#123456" },
        },
      },
    });
    const retention = new StyleRetention({ styleEnvironment: { colorDepth: "truecolor" } });
    const initial = retention.resolveForHost(element);
    expect(initial.get("gradient")).toEqual({
      kind: "gradient",
      value: {
        stops: [
          { position: 0, color: { kind: "ansi16", index: 12 } },
          { position: 0, color: { kind: "ansi256", index: 200 } },
          { position: 10000, color: { kind: "rgba", red: 18, green: 52, blue: 86, alpha: 255 } },
        ],
      },
    });
    expect(initial.get("shadow")).toEqual({
      kind: "shadow",
      value: {
        offset: { x: -2, y: 1 },
        blurRadius: 3,
        spread: 4,
        color: { kind: "rgba", red: 18, green: 52, blue: 86, alpha: 255 },
      },
    });
    const lowered = new StyleRetention({
      styleEnvironment: { colorDepth: "ansi16" },
    }).resolveForHost(element);
    expect(lowered.get("gradient")).toEqual({
      kind: "gradient",
      value: {
        stops: [
          { position: 0, color: { kind: "ansi16", index: 12 } },
          { position: 0, color: { kind: "ansi16", index: 13 } },
          { position: 10000, color: { kind: "ansi16", index: 4 } },
        ],
      },
    });
    const operations: SliceMutation[] = [];
    const handle = { session: 1n, node: 1n, generation: 1n };
    emitPropertyMap(handle, retention.resolveForHost(element), initial, "style", operations);
    expect(operations).toEqual([]);
    const replacement = retention.resolveForHost(
      createElement("text", {
        text: "rich",
        style: { paint: { gradient: { stops: [{ position: 0, color: "red" }] } } },
      }),
    );
    emitPropertyMap(handle, replacement, initial, "style", operations);
    expect(operations).toContainEqual({
      kind: "set-style",
      handle,
      name: "gradient",
      value: {
        kind: "gradient",
        value: { stops: [{ position: 0, color: { kind: "ansi16", index: 1 } }] },
      },
    });
    operations.length = 0;
    emitPropertyMap(
      handle,
      retention.resolveForHost(createElement("text", { text: "rich" })),
      replacement,
      "style",
      operations,
    );
    expect(operations).toContainEqual({ kind: "remove-style", handle, name: "gradient" });
  });

  it.each([{ noColor: true }, { colorDepth: "monochrome" as const }])(
    "retains rich declarations as default identities under %j",
    (environment) => {
      const element = createElement("text", {
        text: "rich",
        style: {
          paint: {
            gradient: { stops: [{ position: 0, color: "bright-blue" }] },
            shadow: { offset: { x: -2, y: 1 }, blurRadius: 3, spread: 4, color: "#123456" },
          },
        },
      });
      const styles = new StyleRetention({ styleEnvironment: environment }).resolveForHost(element);
      expect(styles.get("gradient")).toEqual({
        kind: "gradient",
        value: { stops: [{ position: 0, color: { kind: "default" } }] },
      });
      expect(styles.get("shadow")).toEqual({
        kind: "shadow",
        value: { offset: { x: -2, y: 1 }, blurRadius: 3, spread: 4, color: { kind: "default" } },
      });
    },
  );
});
