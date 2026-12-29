import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const slider = (pixel: boolean): ReactElement =>
  h(
    PixelRouteContext.Provider,
    { value: pixel },
    h(
      Slider,
      { "aria-label": "Volume", defaultValue: 40, step: 10 },
      h(SliderTrack, null, h(SliderThumb)),
    ),
  );

const value = (view: Mounted): string | null =>
  view.accessibility().nodes.find((node) => node.role === "slider")?.value ?? null;

describe("Slider on the pixel route", () => {
  afterEach(unmountAll);

  it("draws a round thumb on a thin rail instead of the block glyph, and still moves by key", async () => {
    const view = await mount(slider(true), { columns: 30, rows: 6 });
    expect(view.frame()).not.toContain("█");
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(value(view)).toBe("50");
  });

  it("keeps the block-glyph thumb on the cell route", async () => {
    const view = await mount(slider(false), { columns: 30, rows: 6 });
    expect(view.frame()).toMatch(/[█▏▎▍▌▋▊▉]/u);
  });
});
