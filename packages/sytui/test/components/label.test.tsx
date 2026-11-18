import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Input, Label, TextField } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/label/label.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

describe("Label", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/label/label.doc.tsx", import.meta.url).pathname,
    element: h(Label, null, "Name"),
    text: "Name",
    token: "foreground",
    long: h(Label, null, "x".repeat(1000)),
  });

  it("is plain text: no accessibility node of its own", async () => {
    const view = await mount(h(Label, null, "Email"));
    expect(view.getByText("Email")).toBeDefined();
    expect(view.accessibility().nodes.some((node) => node.name === "Email")).toBe(false);
  });

  it("names a required field's control without its asterisk", async () => {
    const view = await mount(h(TextField, { isRequired: true }, h(Label, null, "Email"), h(Input)));
    expect(view.frame()).toMatch(/^Email \*$/mu);
    expect(view.getByRole("textbox", { name: "Email", required: true })).toBeDefined();
    expect(view.accessibility().nodes.filter((node) => node.name === "Email")).toHaveLength(1);
  });

  it("takes className and children as functions of the render values", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(Label, {
        className: (values) => {
          seen.push(values);
          return "text-foreground";
        },
        children: () => "From function",
      }),
    );
    expect(view.getByText("From function")).toBeDefined();
    expect(seen.length).toBeGreaterThan(0);
  });
});
