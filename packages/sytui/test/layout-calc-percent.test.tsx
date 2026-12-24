import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

async function frameOf(element: ReactElement): Promise<string> {
  const view = await render(element, { columns: 40, rows: 4 });
  const frame = view.frame();
  await view.unmount();
  return frame;
}

/** The width of a box with `className`, read from where the text after it starts. */
async function boxWidth(container: string, className: string): Promise<number> {
  const frame = await frameOf(
    h(
      "div",
      { className: `flex ${container}` },
      h("div", { className: `shrink-0 ${className}` }, "a"),
      h("span", null, "b"),
    ),
  );
  return (frame.split("\n")[0] ?? "").indexOf("b");
}

describe("percentages inside math functions", () => {
  it("measures calc() against a container whose height is unknown", async () => {
    expect(await boxWidth("w-40", "w-[calc(100%-1rem)]")).toBe(18);
  });

  it("measures min(), max() and clamp() against the container", async () => {
    expect(await boxWidth("w-40", "w-[min(50%,20rem)]")).toBe(10);
    expect(await boxWidth("w-40", "w-[max(50%,1rem)]")).toBe(10);
    expect(await boxWidth("w-40", "w-[clamp(1rem,25%,20rem)]")).toBe(5);
  });

  it("lets the minimum win over the maximum", async () => {
    expect(await boxWidth("w-40", "w-4 min-w-20 max-w-10")).toBe(10);
  });

  it.each(["p-[min(10rem,5%)]", "h-[calc(100%-1px)] w-[calc(100%-1rem)] p-[min(1rem,5%)]"])(
    "draws %s without padding when the width it refers to is unknown",
    async (className) => {
      const frame = await frameOf(
        h(
          "div",
          { className: "flex w-40" },
          h("div", { className: "w-fit" }, h("div", { className }, "a")),
        ),
      );
      expect(frame.trimEnd()).toBe("a");
    },
  );
});
