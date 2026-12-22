import { createElement as h } from "react";
import { run, Canvas, Chart, Image } from "@synthryn/sytui";
import { redBluePng } from "./support/kitty-png.mjs";

// Graphics terminals show pixels; the cell route shows each cellFallback.
const screen = h(
  "view",
  { className: "flex-col p-1" },
  h("text", null, "direct-media-qualification"),
  h(Image, {
    alt: "ALTIMG",
    cellFallback: "FALLIMG",
    bounds: { columns: 16, rows: 3 },
    source: { mimeType: "image/png", data: redBluePng().toString("base64"), width: 8, height: 4 },
  }),
  h(Canvas, {
    width: 16,
    height: 3,
    alt: "ALTCANVAS",
    cellFallback: h("text", null, "FALLCANVAS"),
    shapes: [{ path: "M 4 4 L 124 4 L 124 40 L 4 40 Z", fill: "#00ff00" }],
  }),
  h(Chart, {
    label: "ALTCHART",
    series: [{ id: "load", kind: "bar", points: [{ value: 2 }, { value: 8 }, { value: 5 }] }],
    mode: "blocks",
    profile: "paint",
    width: 16,
    height: 3,
    cellFallback: h("text", null, "FALLCHART"),
  }),
);

const handle = run(screen);
// `run()` starts asynchronously; give the first frames time to reach the terminal before the marker.
setTimeout(() => process.stdout.write("\u001b]9;sytui-phase:ready\u0007"), 1500);
await handle.waitUntilExit();
