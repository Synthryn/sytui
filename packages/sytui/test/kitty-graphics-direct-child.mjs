import { crc32, deflateSync } from "node:zlib";
import { createElement as h } from "react";
import { run, Canvas, Chart, Image } from "@synthryn/sytui";

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

// 8x4 PNG, left half red and right half blue.
function png() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(4, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([
    Buffer.from([0]),
    ...Array.from({ length: 8 }, (_, x) => Buffer.from(x < 4 ? [255, 0, 0] : [0, 0, 255])),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: 4 }, () => row)))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// The direct `run()` path with no legacy bridge: graphics terminals show pixels,
// the cell route shows the author fallback.
const screen = h(
  "view",
  { className: "flex-col p-1" },
  h("text", null, "direct-media-qualification"),
  h(Image, {
    alt: "ALTIMG",
    cellFallback: "FALLIMG",
    bounds: { columns: 16, rows: 3 },
    source: { mimeType: "image/png", data: png().toString("base64"), width: 8, height: 4 },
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
