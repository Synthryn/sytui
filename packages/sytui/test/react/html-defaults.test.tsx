import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../../src/testing.ts";

describe("a span that holds elements", () => {
  it("draws them instead of refusing them", async () => {
    const view = await render(h("span", null, h("span", null, "CN")));
    expect(view.getByText("CN").text).toBe("CN");
  });
});
