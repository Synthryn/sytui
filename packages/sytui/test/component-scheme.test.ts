import { describe, expect, it } from "vitest";

import { createComponentScheme } from "../src/component-scheme.ts";
import { DEFAULT_COMPONENT_THEME, LIGHT_COMPONENT_THEME } from "../src/components/shared/tokens.ts";

type Variables = Readonly<Record<string, string>>;

function schemeOver(
  theme: string,
  rootVariables?: Variables,
): {
  readonly scheme: ReturnType<typeof createComponentScheme>;
  readonly scopes: Map<number, Variables>;
} {
  const scopes = new Map<number, Variables>();
  const scheme = createComponentScheme(
    theme,
    {
      set: (scopeId, _parent, variables) => scopes.set(scopeId, variables),
      remove: (scopeId) => scopes.delete(scopeId),
    },
    rootVariables,
  );
  return { scheme, scopes };
}

const provider = (scopeId: number, parentScopeId: number, variables: Variables) => ({
  scopeId,
  parentScopeId,
  variables,
});
const LIGHT = { "--sytui-color-scheme": "light" };
const DARK = { "--sytui-color-scheme": "dark" };

// A scope that names a ring gives it to the keywords of code and to the fill of focus as well.
const followers = (ring: Variables | string): Variables => {
  const color = typeof ring === "string" ? ring : (ring["--color-ring"] ?? "");
  return { "--color-code-keyword": color, "--color-focus": color };
};

describe("component tokens and the terminal's scheme", () => {
  it("gives the root the light set on a light terminal and takes it back on a dark one", () => {
    const { scheme, scopes } = schemeOver("");
    scheme.follow("dark");
    expect(scopes.size).toBe(0);
    scheme.follow("light");
    expect(scopes.get(0)).toEqual(LIGHT_COMPONENT_THEME);
    scheme.follow("dark");
    expect(scopes.get(0)).toEqual({});
  });

  it("keeps the root's own variables through every scheme change", () => {
    const own = { "--density": "floor" };
    const { scheme, scopes } = schemeOver("", own);
    expect(scopes.get(0)).toEqual(own);
    scheme.follow("light");
    expect(scopes.get(0)).toEqual({ ...LIGHT_COMPONENT_THEME, ...own });
    scheme.follow("dark");
    expect(scopes.get(0)).toEqual(own);
  });

  it("writes the app theme with the root's own variables and keeps both through a change", () => {
    const own = { "--density": "floor" };
    const app = { "--color-primary": "#ff0000" };
    const scopes: Variables[] = [];
    const scheme = createComponentScheme(
      "",
      { set: (_scope, _parent, variables) => scopes.push(variables), remove: () => undefined },
      own,
      () => app,
    );
    scheme.follow("light");
    scheme.follow("dark");
    expect(scopes).toEqual([
      { ...app, ...own },
      { ...LIGHT_COMPONENT_THEME, ...app, ...own },
      { ...app, ...own },
    ]);
  });

  it("leaves every token the application declares alone", () => {
    const { scheme, scopes } = schemeOver(
      "@theme { --color-primary: red; /* --color-card: blue; */ }",
    );
    scheme.follow("light");
    expect(scopes.get(0)).not.toHaveProperty("--color-primary");
    expect(scopes.get(0)).toHaveProperty("--color-card", LIGHT_COMPONENT_THEME["--color-card"]);
  });

  it("adds nothing where the application cleared the default colors", () => {
    const { scheme, scopes } = schemeOver("@theme { --color-*: initial; --color-ink: black; }");
    scheme.follow("light");
    expect(scopes.get(0)).toEqual({});
  });

  it("gives a provider's own mode its token set below a terminal of the other scheme", () => {
    const { scheme, scopes } = schemeOver("");
    scheme.follow("light");
    scheme.apply(provider(1, 0, DARK));
    expect(scopes.get(1)).toEqual({ ...DEFAULT_COMPONENT_THEME, ...DARK });
  });

  describe("text on a ring color of the application's own", () => {
    const RING_TEXT = "--color-ring-foreground";
    const PALE = { "--color-ring": "oklch(0.708 0 0)" };
    const DEEP = { "--color-ring": "oklch(0.3 0 0)" };

    it("reads on the ring of an `@theme` source in both schemes", () => {
      const { scheme, scopes } = schemeOver("@theme { --color-ring: var(--r); --r: #eeeeee; }");
      expect(scopes.get(0)).toEqual({
        [RING_TEXT]: "#000000",
        "--color-focus-foreground": "#000000",
        ...followers("#eeeeee"),
      });
      scheme.follow("light");
      expect(scopes.get(0)).toHaveProperty(RING_TEXT, "#000000");
      scheme.apply(provider(1, 0, LIGHT));
      expect(scopes.get(1)).toHaveProperty(RING_TEXT, "#000000");
    });

    it("keeps the text color the application declares", () => {
      const { scheme, scopes } = schemeOver("@theme { --color-ring-foreground: red; }");
      scheme.apply(provider(1, 0, PALE));
      expect(scopes.get(1)).toEqual({ ...PALE, ...followers(PALE) });
    });

    it("follows the ring of each provider, and an enclosing provider's text color wins", () => {
      const { scheme, scopes } = schemeOver("");
      scheme.apply(provider(1, 0, PALE));
      scheme.apply(provider(2, 1, DEEP));
      expect(scopes.get(1)).toEqual({
        ...PALE,
        ...followers(PALE),
        [RING_TEXT]: "#000000",
        "--color-focus-foreground": "#000000",
      });
      expect(scopes.get(2)).toEqual({
        ...DEEP,
        ...followers(DEEP),
        [RING_TEXT]: "#ffffff",
        "--color-focus-foreground": "#ffffff",
      });
      scheme.apply(provider(1, 0, { ...PALE, [RING_TEXT]: "red" }));
      expect(scopes.get(2)).toEqual({ ...DEEP, ...followers(DEEP) });
    });

    it("leaves an enclosing provider's ring and its text together under a new mode", () => {
      const { scheme, scopes } = schemeOver("");
      scheme.apply(provider(1, 0, PALE));
      scheme.apply(provider(2, 1, LIGHT));
      expect(scopes.get(2)).not.toHaveProperty("--color-ring");
      expect(scopes.get(2)).not.toHaveProperty(RING_TEXT);
    });
  });

  describe("the fill of focus", () => {
    const FOCUS = "--color-focus";
    const FOCUS_TEXT = "--color-focus-foreground";

    it("takes its own text where only the fill is named, and leaves the ring", () => {
      const { scheme, scopes } = schemeOver("");
      scheme.apply(provider(1, 0, { [FOCUS]: "#eeeeee" }));
      expect(scopes.get(1)).toEqual({
        [FOCUS]: "#eeeeee",
        [FOCUS_TEXT]: "#000000",
        "--color-sidebar-ring": "#eeeeee",
      });
    });

    it("is the sidebar's too where the theme names no ring of its own for it", () => {
      const { scheme, scopes } = schemeOver("");
      scheme.apply(provider(1, 0, { [FOCUS]: "#eeeeee" }));
      scheme.apply(provider(2, 0, { [FOCUS]: "#eeeeee", "--color-sidebar-ring": "red" }));
      expect(scopes.get(1)).toHaveProperty("--color-sidebar-ring", "#eeeeee");
      expect(scopes.get(2)).toHaveProperty("--color-sidebar-ring", "red");
    });

    it("follows the ring of a theme copied from the default one", () => {
      const { scheme, scopes } = schemeOver("");
      scheme.apply(provider(1, 0, { ...DEFAULT_COMPONENT_THEME, "--color-ring": "#eeeeee" }));
      expect(scopes.get(1)).toHaveProperty(FOCUS, "#eeeeee");
    });

    it("stays an enclosing provider's under a new mode", () => {
      const { scheme, scopes } = schemeOver("");
      scheme.apply(provider(1, 0, { "--color-ring": "#eeeeee" }));
      scheme.apply(provider(2, 1, LIGHT));
      expect(scopes.get(2)).not.toHaveProperty(FOCUS);
      expect(scopes.get(2)).not.toHaveProperty(FOCUS_TEXT);
    });
  });

  it("keeps a token an enclosing provider declares, and follows when it stops", () => {
    const { scheme, scopes } = schemeOver("");
    scheme.apply(provider(1, 0, { "--color-primary": "red" }));
    scheme.apply(provider(2, 1, LIGHT));
    expect(scopes.get(2)).not.toHaveProperty("--color-primary");
    scheme.apply(provider(1, 0, {}));
    expect(scopes.get(2)).toHaveProperty(
      "--color-primary",
      LIGHT_COMPONENT_THEME["--color-primary"],
    );
  });
});

describe("the text on a ring fill in 16 colours", () => {
  it("is picked by the entry the ring is drawn as, over what the theme names", () => {
    // Dark: the ring falls to bright blue, on which the theme's near black stops at 4.4 to 1.
    const { scheme, scopes } = schemeOver("");
    scheme.follow("dark", true);
    expect(scopes.get(0)?.["--color-ring-foreground"]).toBe("#ffffff");

    scheme.apply(
      provider(1, 0, { "--color-ring": "#fabd2f", "--color-ring-foreground": "#ffffff" }),
    );
    expect(scopes.get(1)?.["--color-ring-foreground"]).toBe("#000000");

    scheme.follow("dark");
    expect(scopes.get(0)?.["--color-ring-foreground"]).toBeUndefined();
    expect(scopes.get(1)?.["--color-ring-foreground"]).toBe("#ffffff");
  });
});
