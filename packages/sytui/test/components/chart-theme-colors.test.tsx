import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Chart } from "../../src/components/index.ts";
import { render, type RenderResult } from "../../src/testing.ts";
import { ThemeProvider } from "../../src/theme-provider/index.ts";

const series = [
  { id: "a", kind: "bar" as const, points: [{ label: "x", value: 2 }] },
  { id: "b", kind: "bar" as const, points: [{ label: "x", value: 3 }] },
];
const chart = () => h(Chart, { label: "c", series, width: 30, height: 6, showLegend: true });

let mounted: RenderResult | null = null;

/** The colours of the two legend swatches of every chart, top to bottom. */
function swatches(app: RenderResult): unknown[] {
  return app
    .frame()
    .split("\n")
    .flatMap((line, row) =>
      [...line.matchAll(/[■●◆▲](?= [ab])/gu)].map(
        (found) => app.cellAt(found.index, row).foreground,
      ),
    );
}

describe("chart colours", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it.each(["cell", "kitty"] as const)("come from the theme, on the %s route", async (renderer) => {
    mounted = await render(
      h(
        "view",
        { className: "flex flex-col" },
        chart(),
        h(
          ThemeProvider,
          { theme: { "--mine": "#00ff00", "--color-chart-1": "var(--mine)" } },
          chart(),
        ),
      ),
      {
        columns: 40,
        rows: 20,
        renderer,
        styleEnvironment: { colorDepth: "truecolor" },
        tailwind: {
          theme: "@theme { --color-chart-1: #ff0000; --color-chart-2: hsl(240 100% 50%); }",
        },
      },
    );
    expect(swatches(mounted)).toEqual([
      "rgb(255,0,0)",
      "rgb(0,0,255)",
      "rgb(0,255,0)",
      "rgb(0,0,255)",
    ]);
  });
});
