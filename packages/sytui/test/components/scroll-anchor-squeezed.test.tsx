import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mount, unmountAll } from "./support.ts";

/** A scroll box in a grid track that a long sibling squeezes to no width. */
const squeezed = h(
  "div",
  { className: "flex" },
  h(
    "div",
    { className: "grid grid-cols-3" },
    h("div", null, h("div", { className: "flex overflow-y-auto" }, h("span", null, "a"))),
  ),
  h("div", null, h("span", null, "123456789012345678901234567890")),
);

describe("a scroll box squeezed to nothing", () => {
  afterEach(async () => {
    await unmountAll();
  });

  it.each([31, 3])("draws a frame at %i columns", async (columns) => {
    const view = await mount(squeezed, { columns, rows: 10 });
    expect(view.frame()).toContain("1");
  });
});
