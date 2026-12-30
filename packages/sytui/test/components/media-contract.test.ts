import { describe, expect, it } from "vitest";
import {
  createMediaSource,
  MAX_MEDIA_PAYLOAD_BYTES,
} from "../../src/components/shared/media-contract.ts";

const source = { mimeType: "image/png", data: "iVBORw0KGgo=" } as const;

describe("media source contract", () => {
  it("rejects unsupported formats and malformed base64 clearly", () => {
    for (const mimeType of ["image/gif", "image/webp"]) {
      expect(() => {
        Reflect.apply(createMediaSource, undefined, [{ ...source, mimeType }]);
      }).toThrow(/invalid-media-mime/u);
    }
    expect(() => createMediaSource({ ...source, data: "AA=A" })).toThrow(/invalid-media-payload/u);
    expect(() => createMediaSource({ ...source, width: 4097, height: 1 })).toThrow(/dimensions/u);
    expect(() => createMediaSource({ ...source, data: "" })).toThrow(/empty payload/u);
    const long = "!".repeat(2_000_000);
    expect(() => createMediaSource({ ...source, data: long })).toThrow(/media-payload-too-large/u);
  });

  it("reads an oversized picture's size from its header when none is declared", () => {
    const png = Buffer.alloc(24);
    png.write("IHDR", 12);
    png.writeUInt32BE(2049, 16);
    png.writeUInt32BE(2048, 20);
    expect(() => createMediaSource({ ...source, data: png.toString("base64") })).toThrow(
      /2049 x 2048 pixels/u,
    );
    // SOI, an application segment, then the frame header: height 3000, width 5000.
    const jpeg = Buffer.from("ffd8ffe000041234ffc000110813881388", "hex");
    jpeg.writeUInt16BE(3000, 13);
    jpeg.writeUInt16BE(5000, 15);
    const data = jpeg.toString("base64");
    expect(() => createMediaSource({ mimeType: "image/jpeg", data })).toThrow(
      /5000 x 3000 pixels/u,
    );
  });
  it("refuses sources beyond the engine and wire payload limit", () => {
    expect(MAX_MEDIA_PAYLOAD_BYTES).toBe(1_048_576);
    const data = Buffer.alloc(MAX_MEDIA_PAYLOAD_BYTES + 1).toString("base64");
    expect(() => createMediaSource({ ...source, data })).toThrow(/media-payload-too-large/u);
    // What the picture's error message says: its size and the limit.
    expect(() => createMediaSource({ ...source, data })).toThrow(
      expect.objectContaining({
        received: "1048577 decoded bytes",
        remedy: "resize or compress the image to at most 1048576 decoded bytes",
      }),
    );
    const edge = Buffer.alloc(MAX_MEDIA_PAYLOAD_BYTES).toString("base64");
    expect(createMediaSource({ ...source, data: edge }).data).toBe(edge);
  });
});
