import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";

const lines = Array.from({ length: 30 }, (_, index) =>
  h("text", { key: index }, `line ${String(index)}`),
);

describe("keys and scroll containers", () => {
  let view: RenderResult | null = null;
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  it("pages a focused scroller with Space", async () => {
    view = await render(
      h("view", { className: "flex flex-col h-20 overflow-y-auto", tabIndex: 0 }, lines),
      { columns: 30, rows: 8 },
    );
    await view.user.keyboard("{Tab}");
    await view.user.keyboard(" ");
    expect(view.frame()).not.toContain("line 0\n");
  });

  it("scrolls the pressed container with the keys until focus moves", async () => {
    view = await render(
      h(
        "view",
        { className: "flex flex-col" },
        h("view", { tabIndex: 0 }, h("text", null, "other")),
        h("view", { className: "flex flex-col h-20 overflow-y-auto" }, lines),
      ),
      { columns: 30, rows: 8 },
    );
    await view.user.pointer({ target: view.getByText("line 1") });
    await view.user.keyboard("{PageDown}");
    expect(view.frame()).not.toContain("line 0\n");
  });
});
