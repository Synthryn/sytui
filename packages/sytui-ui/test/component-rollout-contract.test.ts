import { describe, expect, it } from "vitest";

import type { UIElement } from "@sytui/jsx";
import { CATALOGUE } from "../src/index.ts";
import { LIVE_PROPS } from "./component-fixtures.ts";

/**
 * Rollout contract for SYTUI-3048: the override and replacement guarantees the
 * six-family pilot proved are checked on the authored element of every
 * catalogue row. A row that cannot honour one is listed here with the reason.
 */
const CLASS_NOT_ON_ROOT: Readonly<Record<string, string>> = {
  Tooltip: "className styles the tooltip surface; the root only anchors it to its trigger",
};

/** First-party utilities that stay when a recipe is replaced: structure, not appearance. */
const RETAINED_STRUCTURE: Readonly<Record<string, readonly string[]>> = {
  Avatar: ["row", "bold", "rounded-none"],
};

/** Props without caller paint, so the element carries only first-party defaults. */
function defaultsOnly(entry: (typeof CATALOGUE)[number]): Readonly<Record<string, unknown>> {
  const {
    className: _className,
    style: _style,
    partStyles: _partStyles,
    ...props
  } = LIVE_PROPS[entry.name] ?? entry.examples[0]?.props ?? {};
  return props;
}

function tokens(element: UIElement): readonly string[] {
  const { className } = element.props;
  return typeof className === "string" ? className.split(" ").filter(Boolean) : [];
}

const json = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : typeof item === "function" ? "fn" : item,
  );

/** Everything a user or test can observe besides paint. */
function behaviorOf(element: UIElement): string {
  return json({ bindings: element.props.bindings, semantics: element.props.semantics });
}

const ROWS = CATALOGUE.map((entry) => ({
  name: entry.name,
  render: (extra: Readonly<Record<string, unknown>>): UIElement =>
    entry.component({ id: "probe", ...defaultsOnly(entry), ...extra }),
  rootClass: Object.hasOwn(CLASS_NOT_ON_ROOT, entry.name) ? [] : ["overline"],
  retained: RETAINED_STRUCTURE[entry.name] ?? [],
}));

describe.each(ROWS)("$name", ({ render, rootClass, retained }) => {
  it("takes caller utilities and typed paint on its root", () => {
    expect(
      tokens(render({ className: "overline" })).filter((token) => token === "overline"),
    ).toEqual(rootClass);
    expect(json(render({ style: { paint: { emphasis: ["italic"] } } }).props.style)).toContain(
      '"italic"',
    );
  });

  it("drops its first-party utilities when its recipe is replaced", () => {
    const replaced = tokens(render({ style: { recipe: "bare" } }));
    expect(tokens(render({})).filter((token) => replaced.includes(token))).toEqual(retained);
  });

  it("paints nothing by default on its root once its recipe is replaced", () => {
    expect(json(render({ style: { recipe: "bare" } }).props.style)).not.toContain('"paint"');
  });

  it("keeps bindings and semantics under every presentation", () => {
    const reference = behaviorOf(render({}));
    for (const extra of [
      { className: "overline" },
      { style: { paint: { emphasis: ["italic"] } } },
      { style: { recipe: "bare" } },
    ]) {
      expect(behaviorOf(render(extra))).toBe(reference);
    }
  });
});
