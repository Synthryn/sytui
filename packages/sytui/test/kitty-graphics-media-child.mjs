import { crc32, deflateSync } from "node:zlib";
import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Canvas, Icon, Image, Stack, Text } from "sytui/ui";

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

// 8x4 PNG, left half red and right half blue, with author cellFallback text:
// graphics terminals show pixels, the cell route shows the fallback.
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

const app = createHostedApp({
  element: nativeScreen(
    createNativeStateSource({
      initialState: null,
      render: () =>
        Stack({
          direction: "column",
          className: "p-1",
          children: [
            Text({ text: "media-qualification" }),
            Image({
              alt: "ALTIMG",
              cellFallback: "FALLIMG",
              bounds: { columns: 16, rows: 3 },
              columns: 16,
              source: {
                mimeType: "image/png",
                data: png().toString("base64"),
                width: 8,
                height: 4,
              },
            }),
            Canvas({
              width: 16,
              height: 3,
              alt: "ALTCANVAS",
              cellFallback: Text({ text: "FALLCANVAS" }),
              shapes: [{ path: "M 4 4 L 124 4 L 124 40 L 4 40 Z", fill: "#00ff00" }],
            }),
            Icon({ name: "check", size: 2, label: "OK", className: "fg-accent" }),
          ],
        }),
    }),
  ),
});
await app.start();
process.stdout.write("\u001b]9;sytui-phase:ready\u0007");
await app.run();
