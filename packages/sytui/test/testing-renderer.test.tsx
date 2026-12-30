import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { Meter } from "../src/components/meter/index.ts";
import { render } from "../src/testing.ts";
import { useEnvironment } from "../src/index.ts";

function Probe(): ReactElement {
  const { renderer } = useEnvironment().graphics;
  return h(
    "div",
    { className: "flex flex-col" },
    h("span", null, `route ${renderer.value}`),
    h("span", { className: "cell:hidden" }, "on pixels"),
    h("span", { className: "pixel:hidden" }, "on cells"),
    h(Meter, { "aria-label": "Disk", value: 50, barWidth: 10, locale: "en-US" }),
  );
}

describe("render's renderer option", () => {
  it("answers as on the pixel route and keeps the frame readable", async () => {
    const cells = await render(h(Probe), { columns: 30, rows: 8 });
    const pixels = await render(h(Probe), { columns: 30, rows: 8, renderer: "kitty" });
    try {
      expect(cells.frame()).toContain("route cell\non cells");
      expect(cells.frame()).not.toContain("on pixels");
      expect(pixels.frame()).toContain("route kitty\non pixels");
      expect(pixels.frame()).not.toContain("on cells");
      // The meter's own choice: on pixels its bar is painted cells between two round caps.
      expect(pixels.frame()).toContain("▐        ▌ 50%");
      expect(cells.frame()).not.toContain("▐        ▌");
    } finally {
      await cells.unmount();
      await pixels.unmount();
    }
  });
});
