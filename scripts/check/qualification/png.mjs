// A minimal PNG codec for the qualification goldens: 8-bit RGBA, one IDAT, filter 0 on every
// scanline. It reads only what it writes; a golden edited by another tool is rejected.
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** Encode `rgba` (width * height * 4 bytes) as a PNG file. */
export function encodePng(width, height, rgba) {
  if (rgba.length !== width * height * 4) throw new Error("rgba does not match the dimensions");
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row += 1) {
    scanlines.set(rgba.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Decode a PNG written by `encodePng`. */
export function decodePng(file) {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  let width = 0;
  let height = 0;
  const data = [];
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at);
    const type = file.toString("latin1", at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (!body.subarray(8, 13).equals(Buffer.from([8, 6, 0, 0, 0]))) {
        throw new Error("only 8-bit RGBA without interlace is supported");
      }
    } else if (type === "IDAT") {
      data.push(body);
    }
    at += 12 + length;
  }
  const scanlines = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  if (scanlines.length !== (stride + 1) * height) throw new Error("unexpected PNG data length");
  const rgba = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row += 1) {
    const start = row * (stride + 1);
    if (scanlines[start] !== 0) throw new Error("only scanline filter 0 is supported");
    rgba.set(scanlines.subarray(start + 1, start + 1 + stride), row * stride);
  }
  return { width, height, rgba };
}
