import { describe, expect, it } from "vitest";
import { COMPONENT_DOCS } from "../src/docs/docs-registry.ts";
import type { ComponentDoc } from "../src/docs/shared/doc.ts";

/** Props that change what a component looks like or does, so that a page has to show them. */
const LOOKS = /^is[A-Z]|^(selectionMode|orientation|placement|side|variant|size|tone|align)$/u;

/** The values of a documented string union: `"small" | "default"`. */
const valuesOf = (type: string): string[] =>
  [...type.matchAll(/"([^"]+)"/gu)].flatMap(([, value]) => (value === undefined ? [] : [value]));

const sourcesOf = (doc: ComponentDoc): string =>
  [doc.source, ...(doc.variants ?? []).map(({ source }) => source ?? "")].join("\n");

/** What the grid of a page holds: its row, size and state names. */
const gridOf = (doc: ComponentDoc): ReadonlySet<string> =>
  new Set(
    doc.axes === undefined
      ? []
      : [
          doc.axes.rowName.toLowerCase(),
          ...[...doc.axes.rows, ...doc.axes.sizes, ...doc.axes.states].map(({ id }) => id),
        ],
  );

/**
 * Documented looks that neither an example nor a grid shows. A part is also shown by the grid of
 * the page it stands on.
 */
function neverShown(doc: ComponentDoc, page: ComponentDoc): string[] {
  const source = sourcesOf(doc);
  const family = [page, ...(page.parts ?? [])];
  const grid = new Set(family.flatMap((entry) => [...gridOf(entry)]));
  return doc.props
    .filter(({ name }) => LOOKS.test(name))
    .flatMap(({ name, type, default: initial }) => {
      const values = valuesOf(type);
      if (values.length === 0)
        return grid.has(name) || new RegExp(`\\b${name}\\b`, "u").test(source) ? [] : [name];
      return values
        .filter(
          (value) =>
            !grid.has(value) &&
            !source.includes(`${name}="${value}"`) &&
            !(initial?.includes(value) === true),
        )
        .map((value) => `${name}=${value}`);
    })
    .filter((look) => {
      const id = look.slice(look.indexOf("=") + 1);
      return family.every((entry) => entry.axes?.omitted?.[id] === undefined);
    });
}

describe("pages", () => {
  it.each(
    COMPONENT_DOCS.flatMap((page) =>
      [page, ...(page.parts ?? [])].map((doc) => [doc.name, doc, page] as const),
    ),
  )("%s shows every look it documents", (_name, doc, page) => {
    expect(neverShown(doc, page)).toEqual([]);
  });
});
