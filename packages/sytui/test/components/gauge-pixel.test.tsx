import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Meter } from "../../src/components/meter/index.ts";
import { ProgressBar } from "../../src/components/progress-bar/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { mount, unmountAll } from "./support.ts";

const routed = (pixel: boolean, gauge: ReactElement): ReactElement =>
  h(PixelRouteContext.Provider, { value: pixel }, gauge);

const meter = h(Meter, { "aria-label": "Disk", value: 50, barWidth: 10, locale: "en-US" });
const busy = h(ProgressBar, { "aria-label": "Busy", isIndeterminate: true, barWidth: 12 });

describe("Meter and ProgressBar on the pixel route", () => {
  afterEach(unmountAll);

  it("draws a thin rail instead of block glyphs and still publishes its value", async () => {
    const view = await mount(routed(true, meter), { columns: 30, rows: 4 });
    expect(view.frame()).not.toContain("█");
    expect(view.frame()).toContain("50%");
    expect(view.accessibility().nodes.find((node) => node.role === "meter")?.value).toBe("50%");
  });

  it("keeps the block glyph track on the cell route", async () => {
    const view = await mount(routed(false, meter), { columns: 30, rows: 4 });
    expect(view.frame()).toContain("█████");
  });

  it("draws an indeterminate bar without glyphs on the pixel route", async () => {
    const view = await mount(routed(true, busy), { columns: 30, rows: 4 });
    expect(view.frame()).not.toContain("█");
  });

  it("keeps the block glyph track for plain ASCII glyphs on the pixel route", async () => {
    const ascii = h(Meter, { "aria-label": "Disk", value: 50, barWidth: 10, glyphs: "ascii" });
    const view = await mount(routed(true, ascii), { columns: 30, rows: 4 });
    expect(view.frame()).toContain("#####-----");
  });
});
