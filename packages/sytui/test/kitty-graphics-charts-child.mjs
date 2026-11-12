import { createElement as h } from "react";
import { Chart, run } from "sytui";

// Chart with profile="paint": graphics terminals draw its vector layers, the cell route
// shows the author fallback and the block plot. Product gap: sytui has no Sparkline
// component yet, so the sparkline is a one-row line Chart whose cell fallback is the block plot.
const points = [1, 4, 2, 6, 3, 8, 5, 9].map((value, index) => ({ x: index, value }));
const handle = run(
  h(
    "view",
    { className: "flex-col p-1" },
    h("text", null, "charts-qualification"),
    h(Chart, {
      label: "builds",
      width: 20,
      height: 4,
      mode: "blocks",
      profile: "paint",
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
      profile: "paint",
      cellFallback: h(Chart, {
        label: "latency",
        width: 8,
        height: 1,
        mode: "blocks",
        series: [{ id: "latency", kind: "bar", points }],
      }),
      // The line is the second series, so its colour differs from the bars of the chart above.
      series: [
        { id: "target", kind: "line", points: points.map(({ x }) => ({ x, value: null })) },
        { id: "latency", kind: "line", points },
      ],
    }),
  ),
);
// `run()` starts asynchronously; give the first frames time to reach the terminal before the marker.
setTimeout(() => process.stdout.write("\u001b]9;sytui-phase:ready\u0007"), 1500);
await handle.waitUntilExit();
