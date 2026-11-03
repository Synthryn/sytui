import { describe, expect, it } from "vitest";
import { textOf } from "./helpers.ts";

import {
  Sparkline,
  downsampleSparkline,
  normalizeSparklineSeries,
  renderSparkline,
  sparklineSummary,
} from "../src/catalogue/sparkline.ts";

describe("Sparkline", () => {
  it("keeps missing samples as gaps and sanitizes non-finite values", () => {
    expect(
      normalizeSparklineSeries([1, Number.NaN, Number.POSITIVE_INFINITY, null, { value: -2 }, {}]),
    ).toEqual([1, null, null, null, -2, null]);
    expect(sparklineSummary([1, null, 3])).toBe("min 1, max 3, latest 3, 1 missing");
    expect(sparklineSummary([1, 3, null])).toBe("min 1, max 3, latest missing, 1 missing");
  });

  it("downsamples deterministically while retaining endpoints", () => {
    const source = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    expect(downsampleSparkline(source, 3)).toEqual([0, 4, 8]);
    expect(downsampleSparkline(source, 3)).toEqual(downsampleSparkline(source, 3));
  });

  it("renders bounded block and braille cells at tiny widths and extremes", () => {
    const values = [Number.MIN_VALUE, -Number.MAX_VALUE, null, Number.MAX_VALUE];
    const blocks = renderSparkline(values, { mode: "blocks", width: 3 });
    const braille = renderSparkline(values, { mode: "braille", width: 3 });
    expect(blocks).toHaveLength(3);
    expect(braille).toHaveLength(3);
    expect(renderSparkline([1, 2], { mode: "blocks", width: 8 })).toHaveLength(8);
    expect(renderSparkline(values, { mode: "blocks", width: 1 })).toHaveLength(1);
  });

  it("always exposes a textual range summary and honors the forced cell route", () => {
    const rich = Sparkline({
      alt: "request latency trend",
      columns: 20,
      label: "latency",
      series: [1, 2, 3],
      showSummary: true,
      width: 40,
    });
    expect(textOf(rich)).toContain("min 1, max 3, latest 3");
    expect(rich.props).toMatchObject({
      semantics: {
        role: "chart",
        name: "latency",
        value: "min 1, max 3, latest 3",
        description: "request latency trend",
      },
    });

    expect(Sparkline({ columns: 20, series: [1, 2, 3] }).children[0]?.kind).toBe("text");
  });

  it("uses the bounded empty label when every sample is missing", () => {
    const sparkline = Sparkline({
      columns: 20,
      emptyLabel: "waiting for telemetry",
      series: [null],
    });
    expect(textOf(sparkline)).toBe("waiting for telemetry");
    expect(sparkline.props).toMatchObject({
      semantics: { value: "waiting for telemetry", description: "waiting for telemetry" },
    });
  });

  it("emits a retained vector line whose cell fallback is the text plot", () => {
    const series = [1, 3, 2, 5];
    const cell = Sparkline({ columns: 20, series, width: 8 });
    for (const profile of ["paint", "auto"] as const) {
      const canvas = Sparkline({ columns: 20, profile, series, width: 8 }).children[0];

      expect(canvas?.props["canvas.paths"]).toBeInstanceOf(Uint8Array);
      expect(canvas?.props["canvas.alt"]).toBe("min 1, max 5, latest 5");
      expect(canvas?.children).toMatchObject([
        { props: { cellFallback: true }, children: [{ props: { text: textOf(cell) } }] },
      ]);
    }
    expect(Sparkline({ columns: 20, profile: "cell", series }).children[0]?.kind).toBe("text");
  });

  it("keeps the text plot when no sample can be drawn", () => {
    const empty = Sparkline({ columns: 20, profile: "paint", series: [null, undefined] });

    expect(empty.children[0]?.props["canvas.paths"]).toBeUndefined();
    expect(textOf(empty)).toBe("no data");
  });
});
