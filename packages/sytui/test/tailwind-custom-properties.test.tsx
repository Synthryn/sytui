import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

const columnOf = (mounted: Awaited<ReturnType<typeof render>>, text: string): number => {
  const line =
    mounted
      .frame()
      .split("\n")
      .find((row) => row.includes(text)) ?? "";
  return line.indexOf(text);
};

describe("custom properties inherit down the retained tree", () => {
  it("lets the nearest declaration win over a farther ancestor's", async () => {
    const element = h(
      "view",
      { className: "[--pad:8px]" },
      h(
        "view",
        { className: "[--pad:32px]" },
        h("view", { className: "pl-(--pad)" }, h("text", null, "N")),
      ),
    );
    const mounted = await render(element, { columns: 40, rows: 6 });
    expect(columnOf(mounted, "N")).toBe(4);
    await mounted.unmount();
  });

  it("restyles descendants when an ancestor's variable changes", async () => {
    const make = (pad: string): ReactElement =>
      h(
        "view",
        { className: `[--pad:${pad}]` },
        h("view", null, h("view", { className: "pl-(--pad)" }, h("text", null, "R"))),
      );
    const mounted = await render(make("8px"), { columns: 40, rows: 6 });
    expect(columnOf(mounted, "R")).toBe(1);
    await mounted.rerender(make("24px"));
    expect(columnOf(mounted, "R")).toBe(3);
    await mounted.unmount();
  });
});
