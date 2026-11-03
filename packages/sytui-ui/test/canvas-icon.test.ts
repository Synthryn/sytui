import { describe, expect, it } from "vitest";
import { Canvas, Icon, Text, encodeCanvasShapes } from "../src/index.ts";
import { renderNative } from "./helpers.ts";
import { hostPropertiesFor } from "../../sytui-jsx/src/host-values.ts";

const shapes = [{ path: "M 0 0 L 24 0 L 24 24 Z", fill: "#3b82f6" }] as const;

describe("Canvas", () => {
  it("emits canvas.paths bytes and canvas.alt with a fixed cell box", () => {
    const canvas = Canvas({ width: 4, height: 2, alt: "Blue triangle", shapes });
    const properties = hostPropertiesFor(canvas);
    expect(properties.get("canvas.paths")).toEqual({
      kind: "bytes",
      value: encodeCanvasShapes([...shapes]),
    });
    expect(encodeCanvasShapes([...shapes])[0]).toBe(1);
    expect(properties.get("canvas.alt")).toEqual({ kind: "text", value: "Blue triangle" });
    expect(canvas.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 4 }, height: { kind: "cells", value: 2 } },
    });
    expect(canvas.children).toEqual([]);
  });

  it("wraps an authored cellFallback in the display-only container", () => {
    const canvas = Canvas({
      width: 4,
      height: 2,
      alt: "Blue triangle",
      shapes,
      cellFallback: Text({ text: "FALLBACK" }),
    });
    expect(canvas.children[0]?.props.cellFallback).toBe(true);
    expect(canvas.children[0]?.children[0]?.props.text).toBe("FALLBACK");
    expect(() =>
      // @ts-expect-error cellFallback accepts elements only
      Canvas({ width: 4, height: 2, alt: "x", shapes, cellFallback: "nope" }),
    ).toThrow(/cellFallback/u);
  });

  it("validates alt, box size and shapes", () => {
    expect(() => Canvas({ width: 4, height: 2, alt: " ", shapes })).toThrow(/alt/u);
    expect(() => Canvas({ width: 0, height: 2, alt: "x", shapes })).toThrow(/width/u);
    expect(() => Canvas({ width: 4, height: 2.5, alt: "x", shapes })).toThrow(/height/u);
    expect(() =>
      Canvas({ width: 4, height: 2, alt: "x", shapes: [{ path: "m 0 0", fill: "#000" }] }),
    ).toThrow(/unsupported/u);
  });
});

describe("Icon", () => {
  it("emits icon.* properties with the engine's value kinds", () => {
    const icon = Icon({ name: "check", label: "ok", nerdFont: true, glyph: "\u{f00c}" });
    const properties = hostPropertiesFor(icon);
    expect(properties.get("icon.name")).toEqual({ kind: "text", value: "check" });
    expect(properties.get("icon.label")).toEqual({ kind: "text", value: "ok" });
    expect(properties.get("icon.nerdFont")).toEqual({ kind: "bool", value: true });
    expect(properties.get("icon.glyph")).toEqual({ kind: "text", value: "\u{f00c}" });
    expect(icon.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 2 }, height: { kind: "cells", value: 1 } },
    });
  });

  it("defaults the label, scales by rows and omits an absent glyph", () => {
    const icon = Icon({ name: "star", size: 3 });
    const properties = hostPropertiesFor(icon);
    expect(properties.get("icon.label")).toEqual({ kind: "text", value: "[star]" });
    expect(properties.has("icon.glyph")).toBe(false);
    expect(icon.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 6 }, height: { kind: "cells", value: 3 } },
    });
  });

  it("wraps cellFallback and validates inputs", () => {
    const icon = Icon({ name: "check", cellFallback: [Text({ text: "OK" })] });
    expect(icon.children[0]?.props.cellFallback).toBe(true);
    expect(() => Icon({ name: "" })).toThrow(/name/u);
    expect(() => Icon({ name: "check", size: 0 })).toThrow(/size/u);
    expect(() => Icon({ name: "check", label: "caf\u00e9" })).toThrow(/label/u);
    expect(() => Icon({ name: "check", glyph: "" })).toThrow(/glyph/u);
  });
});

const sizes = (element: Parameters<typeof renderNative>[0]) =>
  renderNative(element, {
    viewport: { columns: 20, rows: 4 },
  }).value.result.layout.placements.map((placement) => [
    placement.rect.width,
    placement.rect.height,
  ]);

const cellText = (element: Parameters<typeof renderNative>[0]): string =>
  renderNative(element, { viewport: { columns: 20, rows: 4 } })
    .value.cellFrame.spans.map((span) => span.text)
    .join("");

describe("Rust cell route", () => {
  const fallback = Text({ text: "AUTHOR" });

  it("admits TS-built Canvas and Icon trees and draws the authored cellFallback", () => {
    expect(
      cellText(Canvas({ width: 12, height: 2, alt: "x", shapes, cellFallback: fallback })),
    ).toBe("AUTHOR");
    expect(cellText(Icon({ name: "check", size: 3, cellFallback: fallback }))).toBe("AUTHOR");
  });

  it("keeps the reserved box when there is no fallback", () => {
    expect(sizes(Canvas({ width: 12, height: 2, alt: "x", shapes }))).toContainEqual([12, 2]);
    expect(sizes(Icon({ name: "check", size: 2 }))).toContainEqual([4, 2]);
  });
});
