import { NO_PAGE } from "./no-page.ts";
import { describe, expect, it } from "vitest";
import * as library from "@synthryn/sytui";
import { ALL_COMPONENT_DOCS } from "../src/docs/docs-registry.ts";
import type { ComponentDoc } from "../src/docs/shared/doc.ts";

/** Component-like exports: PascalCase functions, classes and element types, contexts aside. */
const exported = Object.entries(library)
  .filter(([name]) => /^[A-Z][a-z]/u.test(name) && !name.endsWith("Context"))
  .filter(([, value]) => typeof value === "function" || typeof value === "object")
  .map(([name]) => name);

const pages: readonly ComponentDoc[] = ALL_COMPONENT_DOCS.flatMap((page) => [
  page,
  ...(page.parts ?? []),
]);

/** Every sample of a page, those of the parts shown on it included. */
const samplesOf = (slug: string): string => {
  const page = ALL_COMPONENT_DOCS.find((entry) => entry.slug === slug);
  return [page, ...(page?.parts ?? [])]
    .flatMap((doc) => [doc?.source, ...(doc?.variants ?? []).map((one) => one.source)])
    .join("\n");
};

describe("exports", () => {
  it("each have a page, a page that shows them, or a reason", () => {
    const documented = new Set(pages.map((page) => page.name));
    expect(exported.filter((name) => !documented.has(name) && !(name in NO_PAGE))).toEqual([]);
  });

  it("listed as having no page are still exported and still have none", () => {
    const documented = new Set(pages.map((page) => page.name));
    expect(
      Object.keys(NO_PAGE).filter((name) => !exported.includes(name) || documented.has(name)),
    ).toEqual([]);
  });

  it.each(
    Object.entries(NO_PAGE).flatMap(([name, entry]) => ("on" in entry ? [[name, entry.on]] : [])),
  )("%s is in a sample of the %s page", (name, slug) => {
    expect(samplesOf(slug ?? "")).toMatch(new RegExp(`\\b${name ?? ""}\\b`, "u"));
  });
});

describe("samples", () => {
  it("import from node:fs only what one of them calls", () => {
    const imports = pages.flatMap((page) =>
      [page.source, ...(page.variants ?? []).map((one) => one.source ?? "")].flatMap(
        (source) => source.match(/^import \{.*\} from "node:fs";$/gmu) ?? [],
      ),
    );
    expect(new Set(imports)).toEqual(new Set(['import { readFileSync } from "node:fs";']));
  });
});
