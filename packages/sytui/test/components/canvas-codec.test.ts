import { describe, expect, it } from "vitest";
import {
  MAX_CANVAS_PAYLOAD_BYTES,
  encodeCanvasShapes,
  parseCanvasColor,
  parseCanvasPath,
} from "../../src/components/shared/canvas-codec.ts";

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

describe("canvas path codec", () => {
  it("matches the byte vector pinned by canvas_icon_contract.rs", () => {
    expect(hex(encodeCanvasShapes([{ path: [["M", -1, 0.5]] }]))).toBe(
      "0101000001000000ffffff80000000",
    );
  });

  it("encodes styles in the documented field order", () => {
    const bytes = encodeCanvasShapes([
      {
        path: "M 0 0 L 1 0 Z",
        fill: "#f00",
        fillRule: "evenodd",
        stroke: "rgba(0, 0, 255, 0.5)",
        strokeWidth: 2,
        cap: "round",
        join: "bevel",
        miterLimit: 3,
      },
    ]);
    expect(hex(bytes)).toBe(
      [
        "010100", // version, shape count
        "03", // fill and stroke
        "ff0000ff01", // fill color, evenodd
        "0000ff80000200000102",
        "00030000", // miter limit
        "0300", // three commands
        "000000000000000000", // M 0 0
        "010001000000000000", // L 1 0
        "04", // Z
      ].join(""),
    );
  });

  it("parses SVG data with implicit repetition and rejects unsupported syntax", () => {
    expect(parseCanvasPath("M1,2 3 4 Q1 2 3 4 C1 2 3 4 5 6Z")).toEqual([
      ["M", 1, 2],
      ["L", 3, 4],
      ["Q", 1, 2, 3, 4],
      ["C", 1, 2, 3, 4, 5, 6],
      ["Z"],
    ]);
    expect(() => parseCanvasPath("m 0 0")).toThrow(/command m is unsupported/u);
    expect(() => parseCanvasPath("M 0 0 A 1 1 0 0 0 2 2")).toThrow(/command A is unsupported/u);
    expect(() => parseCanvasPath("M 0")).toThrow(/wrong number/u);
    expect(() => parseCanvasPath("0 0 M")).toThrow(/start with a command/u);
    expect(() => parseCanvasPath("M 0 0 #")).toThrow(/unsupported syntax/u);
    expect(() => encodeCanvasShapes([{ path: "L 0 0" }])).toThrow(/start with M/u);
  });

  it("parses every documented color form and rejects the rest", () => {
    expect(parseCanvasColor("#abc")).toEqual([170, 187, 204, 255]);
    expect(parseCanvasColor("#abcd")).toEqual([170, 187, 204, 221]);
    expect(parseCanvasColor("#102030")).toEqual([16, 32, 48, 255]);
    expect(parseCanvasColor("#10203040")).toEqual([16, 32, 48, 64]);
    expect(parseCanvasColor("rgb(1, 2, 3)")).toEqual([1, 2, 3, 255]);
    expect(parseCanvasColor("rgba(1,2,3,0.5)")).toEqual([1, 2, 3, 128]);
    expect(parseCanvasColor({ red: 1, green: 2, blue: 3 })).toEqual([1, 2, 3, 255]);
    for (const bad of ["red", "#12", "rgb(,,)", "rgb(1,2)", "rgb(256,0,0)", "rgba(0,0,0,2)"]) {
      expect(() => parseCanvasColor(bad)).toThrow(/canvas/u);
    }
    expect(() => parseCanvasColor({ red: 1.5, green: 0, blue: 0 })).toThrow(/integers/u);
  });

  it("rejects out-of-range geometry and invalid stroke values", () => {
    expect(() => encodeCanvasShapes([{ path: [["M", Number.NaN, 0]] }])).toThrow(/finite/u);
    expect(() => encodeCanvasShapes([{ path: [["M", 65_537, 0]] }])).toThrow(/within/u);
    const stroke = { path: [["M", 0, 0]], stroke: "#000" } as const;
    expect(() => encodeCanvasShapes([{ ...stroke, strokeWidth: -1 }])).toThrow(/invalid/u);
    expect(() => encodeCanvasShapes([{ ...stroke, miterLimit: 0.5 }])).toThrow(/invalid/u);
    expect(() =>
      encodeCanvasShapes(Array.from({ length: 257 }, () => ({ path: "M 0 0" }))),
    ).toThrow("canvas has 257 shapes; the limit is 256");
  });

  it("rejects payloads over the byte cap with a clear error", () => {
    const path = Array.from({ length: 4_000 }, () => ["C", 1, 2, 3, 4, 5, 6] as const);
    const shapes = Array.from({ length: 12 }, () => ({ path: [["M", 0, 0], ...path] as const }));
    expect(() => encodeCanvasShapes(shapes)).toThrow(
      `canvas payload exceeds ${String(MAX_CANVAS_PAYLOAD_BYTES)} bytes`,
    );
  });
});
