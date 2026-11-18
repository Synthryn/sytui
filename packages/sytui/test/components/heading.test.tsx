import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Heading, HeadingContext } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/heading/heading.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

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

  it("takes className and children as functions of the render values", async () => {
    const view = await mount(
      h(Heading, { className: () => "text-primary", children: () => "Computed" }),
    );
    expect(view.getByRole("heading", { name: "Computed" })).toMatchObject({
      role: "heading",
      name: "Computed",
    });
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
