import { describe, expect, it } from "vitest";
import { descendants, textOf } from "./helpers.ts";

import { Gauge } from "../src/gauge.ts";
import { Progress, normalizeValueRange } from "../src/progress.ts";
import type { UIPropValue } from "@sytui/jsx";

function isSingleCellText(value: UIPropValue): value is string {
  return typeof value === "string" && value.length === 1;
}

describe("Progress and Gauge primitives", () => {
  it("normalizes invalid ranges and clamps values", () => {
    expect(normalizeValueRange(Number.POSITIVE_INFINITY, 10, 5)).toEqual({
      min: 10,
      max: 11,
      value: 10,
      ratio: 0,
    });
    expect(
      Progress({ value: Number.POSITIVE_INFINITY, min: 10, max: 20, columns: 20 }).props,
    ).toMatchObject({
      semantics: { role: "progressbar", value: "0%", description: "10 of 20" },
    });
  });

  it("keeps progress ratios finite across large and subnormal ranges", () => {
    const maximum = Number.MAX_VALUE;
    const ratios = [-maximum, -maximum / 2, 0, maximum / 2, maximum].map(
      (value) => normalizeValueRange(value, -maximum, maximum).ratio,
    );

    expect(ratios).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(normalizeValueRange(Number.MIN_VALUE, 0, 3 * Number.MIN_VALUE).ratio).toBeCloseTo(1 / 3);

    const progressMidpoint = Progress({
      value: 0,
      min: -maximum,
      max: maximum,
      width: 8,
      columns: 80,
      noColor: true,
    });
    const progressUpper = Progress({
      value: maximum,
      min: -maximum,
      max: maximum,
      width: 8,
      columns: 80,
      noColor: true,
    });
    const gaugeMidpoint = Gauge({
      value: 0,
      min: -maximum,
      max: maximum,
      width: 8,
      columns: 80,
      showValue: false,
    });
    const gaugeUpper = Gauge({
      value: maximum,
      min: -maximum,
      max: maximum,
      width: 8,
      columns: 80,
      showValue: false,
    });

    expect(progressMidpoint.props.semantics).toMatchObject({ value: "50%" });
    expect(progressUpper.props.semantics).toMatchObject({ value: "100%" });
    expect(textOf(progressMidpoint)).toBe("####.... 50%");
    expect(textOf(progressUpper)).toBe("######## 100%");
    expect(textOf(gaugeMidpoint)).toBe("####....");
    expect(textOf(gaugeUpper)).toBe("########");
  });

  it("keeps indeterminate output understandable without motion", () => {
    const animated = Progress({
      indeterminate: true,
      animated: true,
      frame: 2,
      width: 6,
      noColor: true,
    });
    const staticFrame = Progress({
      indeterminate: true,
      animated: true,
      frame: 2,
      reducedMotion: true,
      width: 6,
      noColor: true,
    });

    expect(textOf(animated)).toContain("..>...");
    expect(textOf(staticFrame)).toContain("?.....");
    expect(staticFrame.props).toMatchObject({
      semantics: { value: "indeterminate", live: "off" },
    });
  });

  it("announces gauge ranges and thresholds while retaining a cell fallback", () => {
    const gauge = Gauge({
      value: [20, 80],
      min: 0,
      max: 100,
      thresholds: [
        { value: 60, tone: "warning" },
        { value: 75, tone: "danger" },
      ],
      noColor: true,
      columns: 80,
      label: "memory",
    });

    expect(textOf(gauge)).toMatch(/#+/u);
    expect(textOf(gauge)).toContain("[danger]");
    expect(JSON.stringify(gauge.props.className)).not.toContain("fg-danger");
    expect(gauge.props).toMatchObject({
      semantics: {
        role: "progressbar",
        name: "memory",
        value: "20–80",
        description: "20–80 of 0–100; thresholds: warning at 60, danger at 75",
      },
    });
  });

  it("draws a coloured progress bar as a rounded filled pill instead of text", () => {
    const progress = Progress({ value: 50, width: 10, columns: 80, className: "fg-success" });
    const parts = descendants(progress).filter((node) => node.props.label === "progress track");

    expect(textOf(progress)).toBe("50%");
    expect(textOf(progress)).not.toContain("#");
    expect(parts).toHaveLength(1);
    expect(parts[0]?.props.className).toContain("rounded-full");
    expect(parts[0]?.children.map((child) => child.props.className)).toEqual([
      "bg-success rounded-full",
    ]);
  });

  it("fills a scalar gauge from the range origin", () => {
    const gauge = Gauge({ value: 50, min: 0, max: 100, width: 10, columns: 80 });
    expect(textOf(gauge)).toBe("#####..... 50");
  });

  it("omits wide suffixes and markers from compact cell tracks", () => {
    const gauge = Gauge({
      value: 50,
      max: 100,
      width: 20,
      columns: 20,
      noColor: true,
      tone: "danger",
    });
    const progress = Progress({ value: 50, width: 20, columns: 20, noColor: true });

    expect(textOf(gauge)).toHaveLength(20);
    expect(textOf(progress)).toHaveLength(20);
  });

  it("uses vertical cell dimensions and remains bounded at tiny widths", () => {
    const gauge = Gauge({
      value: 5,
      max: 10,
      orientation: "vertical",
      width: 1000,
      columns: 1,
      showValue: false,
    });

    expect(gauge.children).toHaveLength(1);
    expect(gauge.props).toMatchObject({
      style: {
        layout: {
          direction: "column",
          width: { kind: "cells", value: 1 },
          height: { kind: "cells", value: 1 },
          overflow: "clip",
        },
      },
    });
  });

  it.each([80, 20])("keeps a vertical no-color tone cue in the %s-column track", (columns) => {
    const gauge = Gauge({
      value: 50,
      max: 100,
      orientation: "vertical",
      width: 4,
      columns,
      noColor: true,
      tone: "danger",
      label: "memory",
    });

    expect(gauge.children.map((child) => child.props.text)).toEqual([".", ".", "#", "x"]);
    expect(gauge.children).toHaveLength(4);
    expect(gauge.children.every((child) => isSingleCellText(child.props.text))).toBe(true);
    expect(gauge.props).toMatchObject({
      style: {
        layout: {
          width: { kind: "cells", value: 1 },
          height: { kind: "cells", value: 4 },
        },
      },
      semantics: {
        role: "progressbar",
        name: "memory",
        value: "50",
        description: "50 of 0–100",
      },
    });
  });
});
