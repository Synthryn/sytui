import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Chart } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/chart/chart.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mountedInstances, spokenValue, withProp } from "./media-support.ts";
import { mount } from "./support.ts";

const points = [
  { id: "a", label: "Alpha", value: 3 },
  { id: "b", label: "Beta", value: 9 },
];

describe("Chart", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/chart/chart.doc.tsx", import.meta.url).pathname,
    element: h(Chart, { label: "Counts", points, width: 30 }),
    text: "Alpha: 3",
    token: null,
  });

  it("draws one text row per point and summarises the data for assistive technology", async () => {
    const view = await mount(h(Chart, { label: "Counts", points, width: 30, valueSuffix: "ms" }));
    expect(view.frame()).toContain("Alpha");
    expect(view.frame()).toContain("9ms");
    expect(spokenValue(view, "chart", "Counts")).toContain("Beta: 9ms");
  });

  it("shows the empty and invalid labels", async () => {
    const empty = await mount(h(Chart, { label: "Counts", points: [] }));
    expect(empty.frame()).toContain("no data");
    await empty.unmount();
    const invalid = await mount(
      h(Chart, {
        label: "Counts",
        points: [{ id: "x", label: "X", value: Number.NaN }],
        invalidLabel: "bad",
      }),
    );
    expect(invalid.frame()).toContain("bad");
  });

  it("draws the cell plot on the cell route and retains the vector layers for graphics", async () => {
    const series = [
      { id: "s", kind: "bar", points: [{ value: 1 }, { value: 4 }, { value: 2 }] },
    ] as const;
    const plot = await mount(
      h(Chart, { label: "Load", series, mode: "blocks", width: 20, height: 4 }),
    );
    expect(plot.frame()).toMatch(/[▁▂▃▄▅▆▇█]/u);
    await plot.unmount();
    const paint = await mount(
      h(Chart, { label: "Load", series, mode: "blocks", profile: "paint", width: 20, height: 4 }),
    );
    expect(
      mountedInstances().some((instance) => instance.props["canvas.paths"] instanceof Uint8Array),
    ).toBe(true);
    expect(paint.frame()).toMatch(/[▁▂▃▄▅▆▇█]/u);
  });

  it("prints the legend, the values and the point labels once, in the margins of the plot", async () => {
    const series = [
      {
        id: "visits",
        label: "Visits",
        kind: "line",
        points: [
          { label: "Mon", value: 120 },
          { label: "Tue", value: 330 },
        ],
      },
    ] as const;
    const chart = { label: "Week", series, showLegend: true, width: 30, height: 6 } as const;
    const view = await mount(h(Chart, { ...chart, mode: "blocks", profile: "paint" }));
    const lines = view.frame().split("\n");
    expect(lines[0]).toBe("    ■ Visits");
    expect(lines[1]).toMatch(/^300 \+/u);
    expect(lines[5]).toBe("   Mon                     Tue");
    expect(view.frame().split("Visits")).toHaveLength(2);
    expect(withProp("canvas.paths").parent?.children).toHaveLength(2);
    await view.unmount();

    const table = await mount(h(Chart, { ...chart, profile: "paint" }));
    expect(table.frame()).toContain("Mon: 120");
    expect(table.frame()).not.toContain("■");
    expect(withProp("canvas.paths").parent?.children).toHaveLength(1);
  });

  it("replaces the generated rows with an authored fallback", async () => {
    const view = await mount(
      h(Chart, { label: "Load", points, cellFallback: h("text", null, "FALLCHART") }),
    );
    expect(view.frame()).toContain("FALLCHART");
    expect(view.frame()).not.toContain("Alpha");
  });
});
