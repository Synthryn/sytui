import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Meter } from "../../src/components/meter/index.ts";
import { ProgressBar } from "../../src/components/progress-bar/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import type { VirtualCell } from "../../src/testing-virtual-screen.ts";
import { mount, unmountAll } from "./support.ts";

const routed = (pixel: boolean, gauge: ReactElement): ReactElement =>
  h(PixelRouteContext.Provider, { value: pixel }, gauge);

const meter = h(Meter, { "aria-label": "Disk", value: 50, barWidth: 10, locale: "en-US" });
const busy = h(ProgressBar, { "aria-label": "Busy", isIndeterminate: true, barWidth: 12 });

const redFill = (value: number): ReactElement =>
  h(Meter, { "aria-label": "Disk", value, barWidth: 10, fillClassName: "bg-destructive" });

const colours = async (value: number): Promise<VirtualCell["background"][]> => {
  const view = await mount(routed(true, redFill(value)), {
    columns: 30,
    rows: 4,
    painted: true,
  });
  return Array.from({ length: 10 }, (_, column) => view.cellAt(0, column).background);
};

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

  it("paints no fill for an empty bar", async () => {
    const fill = (await colours(100))[5];
    expect(fill).not.toBeNull();
    expect(await colours(0)).not.toContain(fill);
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
