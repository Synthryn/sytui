import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Icon } from "../../src/components/index.ts";
import { mount, unmountAll } from "./support.ts";

describe("Icon", () => {
  afterEach(unmountAll);

  it("draws the bundled glyph for its name, and the caller's glyph when one is given", async () => {
    const bundled = await mount(h(Icon, { name: "search", label: "Search" }), {
      columns: 20,
      rows: 3,
    });
    expect(bundled.frame()).toContain("○");

    const own = await mount(h(Icon, { name: "search", glyph: "*" }), { columns: 20, rows: 3 });
    expect(own.frame()).toContain("*");
    expect(own.frame()).not.toContain("○");
  });
});
