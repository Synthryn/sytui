import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

describe("an input mounted as the React root", () => {
  it("settles: a predicted focus the host declines is not raised again every frame", async () => {
    const view = await render(h("input", { "aria-label": "x" }));
    expect(view.getByRole("textbox", { name: "x" })).toMatchObject({ role: "textbox", name: "x" });
    await view.unmount();
  }, 3000);
});
