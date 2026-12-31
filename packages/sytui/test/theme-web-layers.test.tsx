import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

/** The width of the box with `className` under `theme`, which also has a `:root` block. */
async function widthOf(theme: string, className = "q"): Promise<number> {
  mounted = await render(
    createElement(
      "view",
      { className: "flex flex-row" },
      createElement("view", { className }, "a"),
      createElement("view", null, "|"),
    ),
    { columns: 40, rows: 3, tailwind: { theme: `:root { --x: 1px; }\n${theme}` } },
  );
  return (mounted.frame().split("\n")[0] ?? "").indexOf("|");
}

describe("a web stylesheet with :root", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("lets a utility beat a rule in @layer components", async () => {
    expect(await widthOf("@layer components { .q { width: 20ch } }", "q w-[10ch]")).toBe(10);
  });

  it("keeps the order of the app's own layers", async () => {
    expect(
      await widthOf(
        "@layer aa, bb; @layer bb { .q { width: 20ch } } @layer aa { .q { width: 5ch } }",
      ),
    ).toBe(20);
  });

  it.each([
    "@media (min-width: 1px) { .q { width: 20ch } }",
    "@supports (display: flex) { .q { width: 20ch } }",
    "@layer base { @media (min-width: 1px) { .q { width: 20ch } } }",
  ])("keeps the class rule of %s", async (theme) => {
    expect(await widthOf(theme)).toBe(20);
  });
});

describe("a rule nested in a selector list", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it.each(["q", "r"])("applies to .%s as to a rule of its own", async (name) => {
    expect(await widthOf(".q, .r { &:not([data-off]) { width: 20ch } }", name)).toBe(20);
    await mounted?.unmount();
    expect(
      await widthOf(".q, .r { &:not([data-off]), &:not([data-on]) { width: 20ch } }", name),
    ).toBe(20);
  });
});

describe("an @import the compiler cannot load", () => {
  it.each(["", ":root { --x: 1px; }"])("is skipped with %j beside it", async (root) => {
    const app = await render(createElement("view", { className: "w-[10ch]" }, "a"), {
      strictUtilities: true,
      tailwind: { theme: `@import "tw-animate-css";\n${root}` },
    });
    expect(app.frame()).toContain("a");
    await app.unmount();
  });
});
