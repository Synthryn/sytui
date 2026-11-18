import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Keyboard, KeyboardContext } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/keyboard/keyboard.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

describe("Keyboard", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/keyboard/keyboard.doc.tsx", import.meta.url)
      .pathname,
    element: h(Keyboard, null, "K"),
    text: "K",
    token: "muted",
    property: "background",
    long: h(Keyboard, null, "x".repeat(1000)),
  });

  it("publishes nothing to accessibility", async () => {
    const view = await mount(h(Keyboard, null, "Ctrl+K"));
    view.getByText("Ctrl+K");
    expect(view.accessibility().nodes.some((node) => node.name === "Ctrl+K")).toBe(false);
  });

  it("takes className and children as functions of the render values", async () => {
    const view = await mount(h(Keyboard, { className: () => "px-2", children: () => "Esc" }));
    expect(view.getByText("Esc")).toMatchObject({ text: "Esc" });
  });

  it("reads its props from KeyboardContext", async () => {
    const view = await mount(
      h(
        KeyboardContext.Provider,
        { value: { slots: { hint: { children: "Esc" } } } },
        h(Keyboard, { slot: "hint" }),
      ),
    );
    expect(view.getByText("Esc")).toMatchObject({ text: "Esc" });
  });
});
