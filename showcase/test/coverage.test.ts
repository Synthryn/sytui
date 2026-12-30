import { describe, expect, it } from "vitest";
import { COMPONENT_DOCS } from "../src/docs/docs-registry.ts";
import type { ComponentDoc } from "../src/docs/shared/doc.ts";
import { libraryLooks, type Look } from "./library-looks.ts";
import { NO_PAGE } from "./no-page.ts";

const LOOKS = libraryLooks();

/** Looks that only a grid can show: an example that names one size leaves the others out. */
const GRID_ONLY = ["size", "variant"];

const sourcesOf = (doc: ComponentDoc): string =>
  [doc.source, ...(doc.variants ?? []).map(({ source }) => source ?? "")].join("\n");

/** What a grid holds: the names of its rows, sizes and states, and what a row is. */
const gridOf = (doc: ComponentDoc): readonly string[] =>
  doc.axes === undefined
    ? []
    : [
        doc.axes.rowName,
        ...[...doc.axes.rows, ...doc.axes.sizes, ...doc.axes.states].map(({ id }) => id),
      ].map((id) => id.toLowerCase());

/**
 * Looks of a component's types that its page does not show: by a grid of the family, by the source
 * of one of its own examples, or by a recorded reason why it cannot be shown.
 */
function unshown(doc: ComponentDoc, page: ComponentDoc, look: Look): string[] {
  const family = [page, ...(page.parts ?? [])];
  const grid = new Set(family.flatMap(gridOf));
  const omitted = (id: string): boolean =>
    family.some((entry) => entry.axes?.omitted?.[id] !== undefined);
  if (omitted(look.name)) return [];
  const source = sourcesOf(doc);
  // A grid names a render flag as it is, and a state prop by its own name or by what its row is.
  const named =
    grid.has(look.name.toLowerCase()) ||
    (look.name === "isOpen" && family.some((entry) => entry.axes?.opens === true));
  if (look.values.length === 0) {
    if (named) return [];
    return look.kind === "prop" && new RegExp(`\\b${look.name}\\b`, "u").test(source)
      ? []
      : [look.name];
  }
  const initial = doc.props.find(({ name }) => name === look.name)?.default;
  return look.values
    .filter((value) => !grid.has(value.toLowerCase()) && !omitted(value))
    .filter(
      (value) =>
        GRID_ONLY.includes(look.name) ||
        (!source.includes(`${look.name}="${value}"`) && initial?.includes(`"${value}"`) !== true),
    )
    .map((value) => `${look.name}=${value}`);
}

const entries = COMPONENT_DOCS.flatMap((page) =>
  [page, ...(page.parts ?? [])].map((doc) => [doc.name, doc, page] as const),
);

describe("pages", () => {
  it("read the looks from the types of the library", () => {
    expect(LOOKS.get("Button")?.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["variant", "size", "isPending", "isHovered"]),
    );
  });

  // A part without a page of its own is listed on the page that shows it; `exports.test.ts` sees
  // to it that every export has a page or is one of these.
  it.each(
    Object.entries(NO_PAGE).flatMap(([name, entry]) => ("on" in entry ? [[name, entry.on]] : [])),
  )("%s has its props listed on the %s page", (name, slug) => {
    const page = COMPONENT_DOCS.find((doc) => doc.slug === slug);
    const listed = new Set(
      [page, ...(page?.parts ?? [])].flatMap((doc) => doc?.props ?? []).map((prop) => prop.name),
    );
    const missing = (LOOKS.get(name ?? "") ?? []).filter(
      (look) => look.kind === "prop" && !listed.has(look.name),
    );
    expect(missing.map((look) => look.name).join(" ")).toBe("");
  });

  it.each(entries)("%s lists every size, variant and state prop", (name, doc) => {
    const listed = new Set(doc.props.map((prop) => prop.name));
    const missing = (LOOKS.get(name) ?? [])
      .filter((look) => look.kind === "prop" && !listed.has(look.name))
      .map((look) => look.name);
    expect(missing.join(" ")).toBe("");
  });

  it.each(entries)("%s shows every size, variant and state", (name, doc, page) => {
    expect((LOOKS.get(name) ?? []).flatMap((look) => unshown(doc, page, look)).join(" ")).toBe("");
  });
});
