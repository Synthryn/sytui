/**
 * Every built-in theme holds 4.5 to 1 for text and 3 to 1 for edges, in the token pairs and in each
 * state of the component default classes.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { completeTheme, THEMES } from "../../../showcase/src/theme.ts";
import {
  SIXTEEN_CODE_FILL,
  SIXTEEN_SELECTED_FILL,
  selectedFocusFill,
} from "../src/components/shared/lost-fills.ts";
import { DEFAULT_COMPONENT_THEME, LIGHT_COMPONENT_THEME } from "../src/components/shared/tokens.ts";
import {
  ansi16Drawn,
  assessStyleContrast,
  assessThemeContrast,
} from "../src/core/style-contrast.ts";

const themes: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "default-dark": DEFAULT_COMPONENT_THEME,
  "default-light": LIGHT_COMPONENT_THEME,
  ...Object.fromEntries(
    Object.entries(THEMES).map(([name, tokens]) => [name, completeTheme(tokens)]),
  ),
};

/** Failures kept on purpose, as `theme foreground/background`, each with its reason. */
const ALLOWED: Readonly<Record<string, string>> = {};

/**
 * Class files whose fills carry no text, so a fill says nothing about the text on it. A thumb between
 * two columns is block glyphs: shapes, whose one edge that matters is checked on its own below.
 */
const NO_TEXT: ReadonlySet<string> = new Set([
  "modal/modal-overlay.ts",
  "selection-indicator/selection-indicator.ts",
  "shared/bar-track.ts",
  "shared/selection-marks.ts",
  "slider/cell-thumb.ts",
  "slider/slider.ts",
]);

/** Themes whose two tokens are less than `minimum` to 1 apart, or that leave one out. */
function themesBelow(first: string, second: string, minimum: number): readonly string[] {
  return Object.entries(themes)
    .filter(([, theme]) => {
      const [one, other] = [theme[first], theme[second]];
      if (one === undefined || other === undefined) return true;
      return assessStyleContrast(one, other, minimum).readable !== true;
    })
    .map(([name]) => name);
}

/** The largest difference of one channel between two `#rrggbb` colours. */
function levelsApart(first: string, second: string): number {
  return Math.max(
    ...[1, 3, 5].map((at) =>
      Math.abs(
        Number.parseInt(first.slice(at, at + 2), 16) -
          Number.parseInt(second.slice(at, at + 2), 16),
      ),
    ),
  );
}

/** `theme surface` for each surface that the hover fill is less than 24 levels from. */
function hoverTooClose(): readonly string[] {
  return Object.entries(themes).flatMap(([name, theme]) =>
    (["--color-background", "--color-card"] as const)
      .filter((surface) => {
        const [hover, under] = [theme["--color-hover"], theme[surface]];
        return hover === undefined || under === undefined || levelsApart(hover, under) < 24;
      })
      .map((surface) => `${name} ${surface}`),
  );
}

const componentTokens: ReadonlySet<string> = new Set(
  Object.keys(DEFAULT_COMPONENT_THEME).map((name) => name.slice("--color-".length)),
);

/** The colours a class may name beside the theme's tokens. */
const LITERALS: Readonly<Record<string, string>> = { black: "#000000", white: "#ffffff" };

const classTokens: ReadonlySet<string> = new Set([...componentTokens, ...Object.keys(LITERALS)]);

type Utility = Readonly<{ token: string; alpha: number }>;
type State = Partial<Record<"bg" | "text", Utility>>;

/** Splits `a:data-[b:c]:bg-x` at the colons outside brackets. */
const segments = (name: string): string[] => name.split(/:(?![^[\]]*\])/u);

/** The background and text token of each variant chain in one class string. */
function states(classes: string, tokens: ReadonlySet<string>): Map<string, State> {
  const found = new Map<string, State>();
  for (const name of classes.split(/\s+/u)) {
    const parts = segments(name);
    const [, property, named, alpha] =
      /^(bg|text)-([a-z0-9-]+?)(?:\/(\d+))?$/u.exec(parts.pop() ?? "") ?? [];
    // A cleared fill shows what is under it, at best the page.
    const token = named === "transparent" ? "background" : named;
    if (token === undefined || !tokens.has(token)) continue;
    const key = parts.join(":");
    found.set(key, {
      ...found.get(key),
      [property === "bg" ? "bg" : "text"]: {
        token,
        alpha: alpha === undefined ? 1 : Number(alpha) / 100,
      },
    });
  }
  return found;
}

const hex = (value: string, alpha: number): string =>
  alpha === 1
    ? value
    : `${value.slice(0, 7)}${Math.round(alpha * 255)
        .toString(16)
        .padStart(2, "0")}`;

function componentSources(): [string, string][] {
  const root = new URL("../src/components/", import.meta.url);
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/u.test(path))
    .toSorted()
    .map((path) => [path, readFileSync(new URL(path, root), "utf8")]);
}

/**
 * Classes that apply only in 16 colours, judged by the entries the engine draws there and not by
 * the themes' own colours.
 */
const SIXTEEN_COLOR_CLASSES: ReadonlySet<string> = new Set([
  SIXTEEN_SELECTED_FILL,
  SIXTEEN_CODE_FILL,
]);

/** `[state] text/bg` for each state pair of `classes` under its minimum in the theme `values`. */
function unreadableStates(
  classes: string,
  values: Readonly<Record<string, string>>,
  draw: (color: string) => string,
): readonly string[] {
  const found = states(classes, classTokens);
  const value = (token: string): string => LITERALS[token] ?? values[`--color-${token}`] ?? "";
  return [...found].flatMap(([key, own]) => {
    // Inactive controls are exempt from the text rule, but their words still have to show.
    const minimum = key.includes("disabled") ? 1.5 : 4.5;
    // A compound chain keeps what its single variants set before it falls back to the base.
    const inherited = segments(key)
      .toReversed()
      .map((part) => found.get(part));
    const layers = [own, ...inherited, found.get("")];
    const bg = layers.find((layer) => layer?.bg)?.bg;
    const text = layers.find((layer) => layer?.text)?.text ?? { token: "foreground", alpha: 1 };
    // Text without a fill of its own is checked against the surfaces by the token pairs.
    if (bg === undefined) return [];
    const surfaces = bg.alpha < 1 ? [value("card"), value("background")] : [value("card")];
    const unreadable = surfaces.some((surface) => {
      const fill = draw(mixed(value(bg.token), bg.alpha, surface));
      return (
        assessStyleContrast(draw(hex(value(text.token), text.alpha)), fill, minimum).readable !==
        true
      );
    });
    return unreadable ? [`[${key || "base"}] ${text.token}/${bg.token}`] : [];
  });
}

/** `file [state] text/bg` for each state pair under its minimum, with the themes it fails in. */
function failingStates(): Map<string, string[]> {
  const failing = new Map<string, string[]>();
  for (const [path, source] of componentSources()) {
    if (NO_TEXT.has(path)) continue;
    for (const [, , classes = ""] of source.matchAll(/(["'`])((?:(?!\1)[^\n])*)\1/gu)) {
      if (SIXTEEN_COLOR_CLASSES.has(classes)) continue;
      for (const [theme, values] of Object.entries(themes)) {
        for (const state of unreadableStates(classes, values, (color) => color)) {
          const id = `${path} ${state}`;
          const list = failing.get(id) ?? [];
          if (!list.includes(theme)) failing.set(id, [...list, theme]);
        }
      }
    }
  }
  return failing;
}

/** A colour as a terminal of 16 colours draws it; unknown stays unreadable. */
const drawn16 = (color: string): string => ansi16Drawn(color) ?? "";

/** `theme [state] text/bg` for each pair of the 16-colour fills that cannot be read as drawn. */
function failingSixteenColorStates(): readonly string[] {
  return Object.entries(themes).flatMap(([theme, values]) =>
    [
      ...SIXTEEN_COLOR_CLASSES,
      selectedFocusFill("ring", values["--color-ring"] ?? ""),
      selectedFocusFill("sidebar-ring", values["--color-sidebar-ring"] ?? ""),
    ].flatMap((classes) =>
      unreadableStates(classes, values, drawn16).map((state) => `${theme} ${state}`),
    ),
  );
}

const channel = (value: string, at: number): number => Number.parseInt(value.slice(at, at + 2), 16);

function mixed(color: string, alpha: number, under: string): string {
  if (alpha === 1) return color;
  return `#${[1, 3, 5]
    .map((at) => Math.round(channel(color, at) * alpha + channel(under, at) * (1 - alpha)))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** The text tokens that these components' default classes use without a fill of their own. */
function unfilledTextTokens(files: readonly string[]): string[] {
  return files.flatMap((file) => {
    const path = `../src/components/${file}-defaults.ts`;
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    return [...source.matchAll(/"([^"\n]*)"/gu)]
      .map(([, classes]) => states(classes ?? "", componentTokens).get(""))
      .flatMap((state) => (state?.text && !state.bg ? [state.text.token] : []));
  });
}

describe("built-in theme contrast", () => {
  it("keeps the hover fill apart from the page and the card", () => {
    expect(hoverTooClose()).toEqual([]);
  });

  it("keeps selected text readable on the selection fill", () => {
    expect(themesBelow("--color-selection-foreground", "--color-selection", 4.5)).toEqual([]);
  });

  it("holds for the token pairs of every theme", () => {
    const failing = Object.entries(themes).flatMap(([name, theme]) =>
      assessThemeContrast(theme)
        .filter((pair) => pair.readable !== true)
        .map((pair) => ({
          id: `${name} ${pair.foregroundToken}/${pair.backgroundToken}`,
          ratio: pair.ratio?.toFixed(2),
        }))
        .filter(({ id }) => ALLOWED[id] === undefined),
    );
    expect(failing).toEqual([]);
  });

  it("stands the slider thumb apart from its track, where the value is read", () => {
    expect(themesBelow("--color-foreground", "--color-border", 3)).toEqual([]);
  });

  it("tells a focused primary control from an unfocused one", () => {
    expect(themesBelow("--color-ring", "--color-primary", 1.4)).toEqual([]);
  });

  it("shows the focus ring on the fill a field has in cells", () => {
    expect(themesBelow("--color-ring", "--color-secondary", 3)).toEqual([]);
  });

  it("keeps links readable on the page and on a card", () => {
    expect(themesBelow("--color-ring", "--color-background", 4.5)).toEqual([]);
    expect(themesBelow("--color-ring", "--color-card", 4.5)).toEqual([]);
  });

  it("keeps code, Markdown and palette words readable where they have no fill", () => {
    const used = unfilledTextTokens([
      "code-block/code-block",
      "markdown/markdown",
      "command-palette/command-palette",
    ]);
    expect(new Set(used)).toContain("ring");
    const failing = [...new Set(used)].flatMap((token) =>
      ["background", "card"].flatMap((surface) =>
        themesBelow(`--color-${token}`, `--color-${surface}`, 4.5).map(
          (theme) => `${theme} ${token}/${surface}`,
        ),
      ),
    );
    expect(failing).toEqual([]);
  });

  it("keeps plain text readable on a secondary surface", () => {
    expect(themesBelow("--color-foreground", "--color-secondary", 4.5)).toEqual([]);
  });

  it("shows a hover on the page and on a card", () => {
    expect(themesBelow("--color-hover", "--color-background", 1.1)).toEqual([]);
    expect(themesBelow("--color-hover", "--color-card", 1.1)).toEqual([]);
  });

  it("holds for every state of the component default classes", () => {
    expect(Object.fromEntries(failingStates())).toEqual({});
  });

  it("holds in 16 colours for the fills drawn only there", () => {
    expect(failingSixteenColorStates()).toEqual([]);
  });
});
