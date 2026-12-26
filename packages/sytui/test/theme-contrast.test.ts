/**
 * Every built-in theme holds 4.5 to 1 for text and 3 to 1 for edges, in the token pairs and in each
 * state of the component default classes.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { THEMES } from "../../../showcase/src/theme.ts";
import { DEFAULT_COMPONENT_THEME, LIGHT_COMPONENT_THEME } from "../src/components/shared/tokens.ts";
import { assessStyleContrast, assessThemeContrast } from "../src/core/style-contrast.ts";

const themes: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "default-dark": DEFAULT_COMPONENT_THEME,
  "default-light": LIGHT_COMPONENT_THEME,
  ...Object.fromEntries(Object.entries(THEMES).map(([name, theme]) => [name, theme])),
};

/** Failures kept on purpose, as `theme foreground/background`, each with its reason. */
const ALLOWED: Readonly<Record<string, string>> = {};

/** Class files whose fills carry no text, so a fill says nothing about the text on it. */
const NO_TEXT: ReadonlySet<string> = new Set([
  "modal/modal-overlay.ts",
  "selection-indicator/selection-indicator.ts",
  "shared/bar-track.ts",
  "shared/selection-marks.ts",
  "slider/slider.ts",
]);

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

/** `file [state] text/bg` for each state pair under its minimum, with the themes it fails in. */
function failingStates(): Map<string, string[]> {
  const tokens = new Set(
    Object.keys(DEFAULT_COMPONENT_THEME).map((name) => name.slice("--color-".length)),
  );
  const failing = new Map<string, string[]>();
  for (const [path, source] of componentSources()) {
    if (NO_TEXT.has(path)) continue;
    for (const [, , classes] of source.matchAll(/(["'`])((?:(?!\1)[^\n])*)\1/gu)) {
      const found = states(classes ?? "", tokens);
      for (const [key, own] of found) {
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
        if (bg === undefined) continue;
        for (const [theme, values] of Object.entries(themes)) {
          const value = (token: string): string => values[`--color-${token}`] ?? "";
          const surfaces = bg.alpha < 1 ? [value("card"), value("background")] : [value("card")];
          const unreadable = surfaces.some((surface) => {
            const fill = mixed(value(bg.token), bg.alpha, surface);
            return (
              assessStyleContrast(hex(value(text.token), text.alpha), fill, minimum).readable !==
              true
            );
          });
          if (!unreadable) continue;
          const id = `${path} [${key || "base"}] ${text.token}/${bg.token}`;
          const list = failing.get(id) ?? [];
          if (!list.includes(theme)) failing.set(id, [...list, theme]);
        }
      }
    }
  }
  return failing;
}

const channel = (value: string, at: number): number => Number.parseInt(value.slice(at, at + 2), 16);

function mixed(color: string, alpha: number, under: string): string {
  if (alpha === 1) return color;
  return `#${[1, 3, 5]
    .map((at) => Math.round(channel(color, at) * alpha + channel(under, at) * (1 - alpha)))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

describe("built-in theme contrast", () => {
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

  it("tells a focused primary control from an unfocused one", () => {
    const same = Object.entries(themes)
      .filter(([, theme]) => {
        const ring = theme["--color-ring"] ?? "";
        const primary = theme["--color-primary"] ?? "";
        return assessStyleContrast(ring, primary, 1.4).readable !== true;
      })
      .map(([name]) => name);
    expect(same).toEqual([]);
  });

  it("keeps plain text readable on a secondary surface", () => {
    const unreadable = Object.entries(themes)
      .filter(([, theme]) => {
        const text = theme["--color-foreground"] ?? "";
        const surface = theme["--color-secondary"] ?? "";
        return assessStyleContrast(text, surface).readable !== true;
      })
      .map(([name]) => name);
    expect(unreadable).toEqual([]);
  });

  it("holds for every state of the component default classes", () => {
    expect(Object.fromEntries(failingStates())).toEqual({});
  });
});
