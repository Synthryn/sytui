import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Separator } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/separator/separator.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

const TOKENS = { tailwind: { theme: "@theme { --color-border: #888888; }" } };
const rule = (props: Record<string, unknown> = {}) =>
  h(
    "view",
    { className: "flex-col" },
    h("text", null, "Above"),
    h(Separator, props),
    h("text", null, "Below"),
  );

describe("Separator", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/separator/separator.doc.tsx", import.meta.url)
      .pathname,
    element: h("view", { className: "flex-col w-full" }, h("text", null, "kept"), h(Separator)),
    text: "kept",
    token: "border",
    themeLabel: "─",
  });

  it("is decorative without a name and published as a separator with one", async () => {
    const unnamed = await mount(rule());
    expect(unnamed.queryByRole("separator")).toBeNull();
    const named = await mount(rule({ "aria-label": "Section" }));
    expect(named.getByRole("separator", { name: "Section" })).toBeDefined();
  });

  it("draws a horizontal rule by default", async () => {
    const view = await mount(rule(), { columns: 20, ...TOKENS });
    expect(view.frame()).toContain("─".repeat(20));
  });

  it("draws a vertical rule on request", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-row h-3" },
        h("text", null, "L"),
        h(Separator, { orientation: "vertical" }),
        h("text", null, "R"),
      ),
      TOKENS,
    );
    expect(view.frame()).toContain("│");
  });

  it("gives className a function of the orientation", async () => {
    const seen: unknown[] = [];
    await mount(
      rule({
        orientation: "vertical",
        className: (values: unknown) => {
          seen.push(values);
          return "w-full border-t border-border";
        },
      }),
    );
    expect(seen[0]).toMatchObject({ orientation: "vertical" });
  });
});
