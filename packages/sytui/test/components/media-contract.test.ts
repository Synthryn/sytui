import { describe, expect, it } from "vitest";
import {
  createMediaSource,
  MAX_MEDIA_PAYLOAD_BYTES,
} from "../../src/components/shared/media-contract.ts";

const source = { mimeType: "image/png", data: "iVBORw0KGgo=" } as const;

describe("media source contract", () => {
  it("rejects unsupported formats and malformed base64 clearly", () => {
    for (const mimeType of ["image/gif", "image/webp"]) {
      // @ts-expect-error GIF and WebP are not decodable by the engine.
      expect(() => createMediaSource({ ...source, mimeType })).toThrow(/invalid-media-mime/u);
    }
    expect(() => createMediaSource({ ...source, data: "AA=A" })).toThrow(/invalid-media-payload/u);
    expect(() => createMediaSource({ ...source, width: 4097, height: 1 })).toThrow(/dimensions/u);
  });
  it("refuses sources beyond the engine and wire payload limit", () => {
    expect(MAX_MEDIA_PAYLOAD_BYTES).toBe(1_048_576);
    const data = Buffer.alloc(MAX_MEDIA_PAYLOAD_BYTES + 1).toString("base64");
    expect(() => createMediaSource({ ...source, data })).toThrow(/media-payload-too-large/u);
    const edge = Buffer.alloc(MAX_MEDIA_PAYLOAD_BYTES).toString("base64");
    expect(createMediaSource({ ...source, data: edge }).data).toBe(edge);
  });
});
