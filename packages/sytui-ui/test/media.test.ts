import { describe, expect, it } from "vitest";
import {
  Image,
  createMediaSource,
  MAX_MEDIA_PAYLOAD_BYTES,
  type ImageProps,
} from "../src/index.ts";
import { hostPropertiesFor } from "../../sytui-jsx/src/host-values.ts";

const source = { mimeType: "image/png", data: "iVBORw0KGgo=" } as const;
const props: ImageProps = {
  source,
  alt: "Architecture",
  bounds: { columns: 8, rows: 4 },
  columns: 20,
};
function content(options: Partial<ImageProps> = {}) {
  const child = Image({ ...props, ...options }).children[0];
  if (child === undefined) throw new Error("image content missing");
  return child;
}
describe("retained images", () => {
  it("emits bytes, fit and alt through the existing host property path", () => {
    const properties = hostPropertiesFor(content({ fit: "cover" }));
    expect(properties.get("image.source")).toEqual({
      kind: "bytes",
      value: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    });
    expect(properties.get("image.alt")).toEqual({ kind: "text", value: "Architecture" });
    expect(properties.get("image.fit")).toEqual({ kind: "text", value: "cover" });
  });
  it("retains cell fallback inside the image's fixed content box", () => {
    const image = content({ cellFallback: "API -> worker" });
    expect(image.children[0]?.props.cellFallback).toBe(true);
    expect(image.children[0]?.children[0]?.props.text).toBe("API -> worker");
    expect(image.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 8 }, height: { kind: "cells", value: 4 } },
    });
  });
  it("preserves crops as source pixel coordinates", () => {
    const bytes = hostPropertiesFor(content({ crop: { x: 2, y: 3, width: 4, height: 5 } })).get(
      "image.crop",
    );
    expect(bytes).toEqual({
      kind: "bytes",
      value: Uint8Array.of(2, 0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0, 5, 0, 0, 0),
    });
    expect(() => content({ crop: { x: -1, y: 0, width: 1, height: 1 } })).toThrow(/crop/u);
  });
  it("does not submit image bytes during loading or errors", () => {
    expect(
      content({ loading: true, loadingLabel: "Fetching" }).props["image.source"],
    ).toBeUndefined();
    expect(
      content({ error: "failed", errorLabel: "Unavailable" }).children[0]?.children[0]?.props.text,
    ).toBe("Unavailable");
    expect(content({ loading: true }).children[0]?.children[0]?.props.text).toBe(
      "loading: Architecture",
    );
  });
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
  it("keeps semantic text safe and rejects invalid geometry", () => {
    expect(content({ alt: "A\u001bB" }).props["image.alt"]).toBe("AB");
    expect(() => content({ bounds: { columns: 0, rows: 1 } })).toThrow(/bounds/u);
    // @ts-expect-error fit is a closed union.
    expect(() => content({ fit: "stretch" })).toThrow(/fit/u);
  });
});
