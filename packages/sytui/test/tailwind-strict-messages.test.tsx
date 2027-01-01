import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

async function strict(className: string, theme = ""): Promise<RenderResult> {
  mounted = await render(
    createElement(
      "view",
      { className: "flex flex-row" },
      createElement("view", { className }, "a"),
    ),
    { columns: 40, rows: 3, strictUtilities: true, tailwind: { theme } },
  );
  return mounted;
}

describe("strict utilities", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("starts with the svg classes of a shadcn button", async () => {
    const app = await strict(
      "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    );
    expect(app.frame()).toContain("a");
  });

  it.each(["slashed-zero tabular-nums", "tabular-nums slashed-zero", "lining-nums tabular-nums"])(
    "takes %s",
    async (className) => {
      expect((await strict(className)).frame()).toContain("a");
    },
  );

  it("starts with borders whose sides differ in colour", async () => {
    const app = await strict("border border-t-red-500 border-b-blue-500");
    expect(app.frame()).toContain("a");
  });

  it.each(["grid grid-cols-[10vmin_1fr]", "grid grid-rows-[10vmax_1fr]"])(
    "takes the track sizes of %s",
    async (className) => {
      expect((await strict(className)).frame()).toContain("a");
    },
  );

  it("says what -scale-x-100 asks for", async () => {
    await expect(strict("-scale-x-100")).rejects.toThrow(
      "a negative scale mirrors the box, which is not drawn",
    );
  });

  it.each([
    [".a, .b { width: 4ch; &[data-x] { width: 9ch } }"],
    [".a { width: 4ch; &[data-x], &[data-y] { width: 9ch } }"],
  ])("applies the nested rule of %s", async (theme) => {
    mounted = await render(
      createElement(
        "view",
        { className: "flex flex-row" },
        createElement("view", { className: "a", "data-x": "" }, "a"),
        createElement("view", null, "|"),
      ),
      { columns: 40, rows: 3, strictUtilities: true, tailwind: { theme } },
    );
    expect(mounted.frame().indexOf("|")).toBe(9);
  });
});
