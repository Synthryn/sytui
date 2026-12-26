import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../src/components/button/button.ts";
import { render, type RenderResult } from "../src/testing.ts";

const button = (): ReactElement =>
  h(Button, {
    children: (state: { isHovered: boolean }) =>
      h("text", null, state.isHovered ? "hovered" : "resting"),
  });

describe("a terminal window that loses the focus", () => {
  let view: RenderResult | undefined;
  afterEach(async () => {
    await view?.unmount();
    view = undefined;
  });

  it("ends hover, since the pointer is elsewhere", async () => {
    view = await render(button(), { columns: 20, rows: 3 });
    // A pointer move with no button held over the first cell, then the terminal's focus-out report.
    await view.user.keyboard("\u001b[<35;1;1M");
    expect(view.frame()).toContain("hovered");
    await view.user.keyboard("\u001b[O");
    expect(view.frame()).toContain("resting");
  });
});
