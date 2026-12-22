import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import dateField from "../../../../showcase/src/docs/date-field/date-field.doc.tsx";
import numberField from "../../../../showcase/src/docs/number-field/number-field.doc.tsx";
import searchField from "../../../../showcase/src/docs/search-field/search-field.doc.tsx";
import { mount, unmountAll } from "./support.ts";

const lineOf = (frame: string, text: string): string => {
  const line = frame.split("\n").find((candidate) => candidate.includes(text));
  if (line === undefined) throw new Error(`no row holds ${text}`);
  return line;
};

const variantDemo = (title: string): (() => ReactElement) => {
  const found = searchField.variants?.find((variant) => variant.title === title);
  if (found === undefined) throw new Error(`no ${title} variant`);
  return found.Demo;
};

describe("field demos", () => {
  afterEach(unmountAll);

  it("the number field puts its steppers right of the input", async () => {
    const view = await mount(h(numberField.Demo), { columns: 40, rows: 12 });
    const row = lineOf(view.frame(), "3");
    expect(row.indexOf("\uf068")).toBeGreaterThan(row.indexOf("3"));
    expect(row.indexOf("\uf067")).toBeGreaterThan(row.indexOf("\uf068"));
  });

  it("the search field shows a magnifier, a space, then the text, and a clear button", async () => {
    const view = await mount(h(searchField.Demo), { columns: 40, rows: 12 });
    expect(view.frame()).toMatch(/\uf002 +kitty/u);
    expect(view.frame()).toContain("\uf00d");
  });

  it("the empty search field shows the magnifier, a space, then the placeholder", async () => {
    const view = await mount(h(variantDemo("Empty")), { columns: 40, rows: 12 });
    expect(view.frame()).toMatch(/\uf002 +Find a component/u);
  });

  it("the date field shows its label above the bubble that holds the segments", async () => {
    const view = await mount(h(dateField.Demo), { columns: 50, rows: 14 });
    const rows = view.frame().split("\n");
    const label = rows.findIndex((line) => line.includes("Birthday"));
    const box = rows.findIndex((line) => line.includes("6/10/2026"));
    expect(label).toBeGreaterThanOrEqual(0);
    expect(box).toBeGreaterThan(label + 1);
  });
});
