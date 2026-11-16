import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Label } from "../../src/components/index.ts";
import doc from "../../src/components/label/label.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

describe("Label", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../src/components/label/label.doc.tsx", import.meta.url).pathname,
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
