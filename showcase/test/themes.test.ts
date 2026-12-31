import { describe, expect, it } from "vitest";
import { componentThemeCss } from "@synthryn/sytui";
import { completeTheme, THEME_IDS, THEME_INFO, THEMES, type TokenName } from "../src/theme.ts";

const channel = (hex: string, at: number): number => {
  const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/** WCAG 2.x relative luminance of `#rrggbb`. */
const luminance = (hex: string): number =>
  0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);

/** The `--color-*` declarations (the scrim is translucent, so `#rrggbbaa`) of a Tailwind v4 `@theme` block. */
const themeEntries = (css: string): Array<[string, string]> =>
  [...css.matchAll(/^ {2}(--color-[a-z0-9-]+): (#[0-9a-f]{6}(?:[0-9a-f]{2})?);$/gmu)].flatMap(
    ([, name, value]): Array<[string, string]> =>
      name === undefined || value === undefined ? [] : [[name, value]],
  );

/** WCAG 2.x contrast ratio of two `#rrggbb` colours. */
function contrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].toSorted((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** Text on the surface it is drawn on: the body copy, secondary copy, and the text of each filled token. */
const TEXT_ON: readonly (readonly [TokenName, TokenName])[] = [
  ["--color-foreground", "--color-background"],
  ["--color-foreground", "--color-card"],
  ["--color-foreground", "--color-muted"],
  ["--color-muted-foreground", "--color-background"],
  ["--color-muted-foreground", "--color-card"],
  ["--color-muted-foreground", "--color-muted"],
  ["--color-primary-foreground", "--color-primary"],
  ["--color-accent-foreground", "--color-accent"],
  ["--color-selection-foreground", "--color-selection"],
  ["--color-secondary-foreground", "--color-secondary"],
  ["--color-destructive-foreground", "--color-destructive"],
  ["--color-destructive", "--color-card"],
  ["--color-destructive", "--color-background"],
  ["--color-ring", "--color-card"],
  ["--color-success", "--color-card"],
  ["--color-success", "--color-background"],
  ["--color-warning", "--color-card"],
  ["--color-warning", "--color-background"],
  // What the pointer is on keeps its text in the body colour.
  ["--color-foreground", "--color-hover"],
];

describe("themes", () => {
  it("offers at least six themes with a dark and a light scheme", () => {
    expect(THEME_IDS.length).toBeGreaterThanOrEqual(6);
    const schemes = new Set(THEME_IDS.map((id) => THEME_INFO[id].scheme));
    expect(schemes).toEqual(new Set(["dark", "light"]));
    expect(new Set(THEME_IDS.map((id) => THEME_INFO[id].name)).size).toBe(THEME_IDS.length);
  });

  describe.each(THEME_IDS)("%s", (id) => {
    const tokens = THEMES[id];

    it.each(TEXT_ON)("%s on %s meets WCAG AA (4.5:1)", (text, surface) => {
      expect(contrast(tokens[text], tokens[surface])).toBeGreaterThanOrEqual(4.5);
    });

    it("keeps a secondary button apart from the selected row it stands in", () => {
      const channels = (hex: string): number[] =>
        [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
      const accent = channels(tokens["--color-accent"]);
      const secondary = channels(tokens["--color-secondary"]);
      expect(
        Math.hypot(...accent.map((value, at) => value - (secondary[at] ?? 0))),
      ).toBeGreaterThan(20);
    });

    it("draws the page and the card in different colours", () => {
      expect(tokens["--color-card"]).not.toBe(tokens["--color-background"]);
    });

    it("round-trips through the Tailwind v4 @theme block", () => {
      const parsed = Object.fromEntries(themeEntries(componentThemeCss(completeTheme(tokens))));
      expect(parsed).toMatchObject(completeTheme(tokens));
    });

    it("carries an edited card and border to the tokens that repeat them", () => {
      const edited = completeTheme({
        ...tokens,
        "--color-card": "#123456",
        "--color-border": "#654321",
      });
      expect(edited).toMatchObject({
        "--color-popover": "#123456",
        "--color-sidebar": "#123456",
        "--color-input": "#654321",
        "--color-sidebar-border": "#654321",
      });
    });
  });
});
