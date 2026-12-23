import { createElement as h } from "react";
import { Chart } from "@synthryn/sytui";
import { runPainted } from "./support/run-painted.mjs";

// Graphics terminals draw a chart's vector layers; the cell route shows its cellFallback.
const points = [1, 4, 2, 6, 3, 8, 5, 9].map((value, index) => ({ x: index, value }));
const handle = await runPainted(
  h(
    "view",
    { className: "flex-col p-1" },
    h("text", null, "charts-qualification"),
    h(Chart, {
      label: "builds",
      width: 20,
      height: 4,
      mode: "blocks",
      cellFallback: h("text", null, "FALLCHART"),
      series: [
        {
          id: "builds",
          kind: "bar",
          points: [3, 5, 2, 8].map((value, index) => ({
            id: `b${String(index)}`,
            x: index,
            value,
          })),
        },
      ],
    }),
    h(Chart, {
      label: "latency",
      width: 16,
      height: 1,
      mode: "blocks",
      cellFallback: h("text", null, "▁▃▂▅▃▇▄█"),
      // The line is the second series, so its colour differs from the bars of the chart above.
      series: [
        { id: "target", kind: "line", points: points.map(({ x }) => ({ x, value: null })) },
        { id: "latency", kind: "line", points },
      ],
    }),
  ),
);
process.stdout.write("\u001b]9;sytui-phase:ready\u0007");
await handle.waitUntilExit();
