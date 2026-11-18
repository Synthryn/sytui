import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Input, Label, Text, TextContext, TextField } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/text/text.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

describe("Text", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/text/text.doc.tsx", import.meta.url).pathname,
    element: h(Text, null, "Body"),
    text: "Body",
    token: "foreground",
    long: h(Text, null, "x".repeat(1000)),
  });

  it("is plain text with no accessibility node", async () => {
    const view = await mount(h(Text, null, "Hello"));
    expect(view.getByText("Hello")).toBeDefined();
    expect(view.accessibility().nodes.some((node) => node.name === "Hello")).toBe(false);
  });

  it("gives className and children functions the render values and lets a string replace the default", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(
        "view",
        null,
        h(Text, {
          className: (values) => {
            seen.push(values);
            return "font-bold";
          },
          children: () => "Computed",
        }),
        h(Text, { className: "text-primary" }, "Replaced"),
      ),
    );
    expect(view.getByText("Computed")).toBeDefined();
    expect(view.getByText("Replaced")).toBeDefined();
    expect(seen.length).toBeGreaterThan(0);
  });

  it("reads its props from the slot context", async () => {
    const view = await mount(
      h(
        TextContext.Provider,
        { value: { slots: { hint: { children: "From slot" } } } },
        h(Text, { slot: "hint" }),
      ),
    );
    expect(view.getByText("From slot")).toBeDefined();
  });
});

describe("Text in a field", () => {
  it("renders a bare Text (the default slot) inside a TextField", async () => {
    const view = await mount(
      h(TextField, null, h(Label, null, "Name"), h(Input), h(Text, null, "Plain note")),
    );
    expect(view.getByText("Plain note")).toBeDefined();
  });
});

describe("Text slot description", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/text/text.doc.tsx", import.meta.url).pathname,
    element: h(Text, { slot: "description" }, "Hint"),
    text: "Hint",
    token: "muted-foreground",
  });
});
