import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Heading, HeadingContext } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/heading/heading.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mountedInstances } from "./media-support.ts";
import { mount, unmountAll } from "./support.ts";

describe("Heading", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/heading/heading.doc.tsx", import.meta.url)
      .pathname,
    element: h(Heading, null, "Title"),
    text: "Title",
    token: "foreground",
    long: h(Heading, null, "x".repeat(1000)),
  });

  it("publishes the heading role named by its text", async () => {
    const view = await mount(h(Heading, { level: 1 }, "Settings"));
    expect(view.getByRole("heading", { name: "Settings" })).toMatchObject({
      role: "heading",
      name: "Settings",
    });
  });

  it("sizes each level from text-3xl (level 1) down to text-sm (level 6)", async () => {
    const levels = [1, 2, 3, 4, 5, 6] as const;
    await mount(
      h("div", null, ...levels.map((level) => h(Heading, { key: level, level }, `Level ${level}`))),
    );
    const classes = mountedInstances()
      .filter((instance) => instance.props["aria-level"] !== undefined)
      .map((instance) => String(instance.props.className).split(" "));
    const size = /^text-(3xl|2xl|xl|lg|base|sm)$/u;
    expect(classes.map((names) => names.find((name) => size.test(name)))).toEqual([
      "text-3xl",
      "text-2xl",
      "text-xl",
      "text-lg",
      "text-base",
      "text-sm",
    ]);
    // Cells draw one text size, so each level must still differ without it.
    expect(
      new Set(classes.map((names) => names.filter((name) => !size.test(name)).join(" "))).size,
    ).toBe(6);
  });

  it("keeps every level on one readable row at 20 columns on the cell route", async () => {
    const levels = [1, 2, 3, 4, 5, 6] as const;
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col" },
        ...levels.map((level) => h(Heading, { key: level, level }, `Level ${level} title`)),
      ),
      { columns: 20, rows: 8 },
    );
    const rows = view.frame().split("\n");
    for (const level of levels) {
      expect(rows.filter((row) => row.includes(`Level ${level} title`))).toHaveLength(1);
    }
    expect(rows.slice(0, 6).map((row) => row.trimEnd().length)).toEqual(Array(6).fill(13));
  });

  it("takes className and children as functions of the render values", async () => {
    const view = await mount(
      h(Heading, { className: () => "text-primary", children: () => "Computed" }),
    );
    expect(view.getByRole("heading", { name: "Computed" })).toMatchObject({
      role: "heading",
      name: "Computed",
    });
  });

  it("draws an element inside a heading", async () => {
    const view = await mount(h(Heading, null, h("button", null, "Details")));
    view.getByRole("heading", { name: "Details" });
    expect(view.frame()).toContain("Details");
  });

  it("merges props from HeadingContext, the component's own props winning", async () => {
    const view = await mount(
      h(
        HeadingContext.Provider,
        { value: { children: "From context", level: 2 } },
        h(Heading, null),
        h(Heading, null, "Own"),
      ),
    );
    expect(view.getByRole("heading", { name: "From context" })).toMatchObject({
      role: "heading",
      name: "From context",
    });
    expect(view.getByRole("heading", { name: "Own" })).toMatchObject({
      role: "heading",
      name: "Own",
    });
  });
});

describe("Heading slots", () => {
  it("reads a named slot of HeadingContext and rejects an unknown one", async () => {
    const view = await mount(
      h(
        HeadingContext.Provider,
        { value: { slots: { title: { children: "Slotted", level: 1 } } } },
        h(Heading, { slot: "title" }),
      ),
    );
    view.getByRole("heading", { name: "Slotted" });
    await expect(
      mount(h(HeadingContext.Provider, { value: { slots: { title: {} } } }, h(Heading, null, "x"))),
    ).rejects.toThrow(/Invalid slot/u);
  });
});

describe("Heading on cells", () => {
  afterEach(unmountAll);

  it("draws the two highest levels in the colour of text, not in that of a link", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(Heading, { level: 1, children: "Title" }),
        h(Heading, { level: 2, children: "Section" }),
        h("text", { className: "text-foreground" }, "Body"),
      ),
      { columns: 20, rows: 4, painted: true },
    );
    expect(view.cell("Title").foreground).toEqual(view.cell("Body").foreground);
    expect(view.cell("Section").foreground).toEqual(view.cell("Body").foreground);
  });
});
