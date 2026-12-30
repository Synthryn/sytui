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
    text: "Alpha",
    token: null,
  });

  it("mode rows draws one text row per point and summarises the data for assistive technology", async () => {
    const view = await mount(
      h(Chart, { label: "Counts", points, width: 30, valueSuffix: "ms", mode: "rows" }),
    );
    const rows = view.frame().split("\n");
    const alpha = rows.findIndex((row) => row.includes("Alpha"));
    expect(rows[alpha]).toContain("3ms");
    expect(rows[alpha + 1]).toMatch(/Beta.*9ms/u);
    expect(spokenValue(view, "chart", "Counts")).toContain("Beta: 9ms");
  });

  it("names its own width prop when the width is not a whole number of cells", async () => {
    await expect(mount(h(Chart, { label: "Counts", points, width: 12.5 }))).rejects.toThrow(
      /Chart width must be an integer from 1 to/u,
    );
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

  it("with default props draws one plot with its axis and point labels", async () => {
    const view = await mount(h(Chart, { label: "Counts", points, width: 30, height: 6 }));
    const lines = view.frame().split("\n");
    expect(lines[1]).toMatch(/^5 ┤/u);
    expect(lines[5]).toContain("Alpha");
    expect(lines[5]).toContain("Beta");
    expect(view.frame()).toMatch(/[▁▂▃▄▅▆▇█]/u);
    expect(
      mountedInstances().some((instance) => instance.props["canvas.paths"] instanceof Uint8Array),
    ).toBe(true);
    expect(withProp("canvas.paths").parent?.children).toHaveLength(2);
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
    const view = await mount(h(Chart, { ...chart, mode: "blocks" }));
    const lines = view.frame().split("\n");
    expect(lines[0]).toBe("     ■ Visits");
    expect(lines[1]).toMatch(/^300 ┤/u);
    expect(lines[5]).toBe("    Mon                    Tue");
    expect(view.frame().split("Visits")).toHaveLength(2);
    expect(withProp("canvas.paths").parent?.children).toHaveLength(2);
    await view.unmount();

    const table = await mount(h(Chart, { ...chart, mode: "table" }));
    expect(table.frame()).toContain("Mon: 120");
    expect(table.frame()).not.toContain("■");
    expect(mountedInstances().some((instance) => "canvas.paths" in instance.props)).toBe(false);
  });

  it("replaces the generated plot and its labels with an authored fallback", async () => {
    const view = await mount(
      h(Chart, { label: "Load", points, cellFallback: h("text", null, "FALLCHART") }),
    );
    expect(view.frame()).toContain("FALLCHART");
    expect(view.frame()).not.toContain("Alpha");
  });
});
