import { describe, expect, it } from "vitest";

import type { UIElement } from "@sytui/jsx";
import {
  Sparkline,
  downsampleSparkline,
  normalizeSparklineSeries,
  renderSparkline,
  sparklineSummary,
} from "../src/catalogue/sparkline.ts";

function textContent(element: UIElement): string {
  const ownText = typeof element.props.text === "string" ? element.props.text : "";
  return `${ownText}${element.children.map(textContent).join("")}`;
}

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
    expect(textContent(rich)).toContain("min 1, max 3, latest 3");
    expect(rich.props).toMatchObject({
      semantics: {
        role: "chart",
        name: "latency",
        value: "min 1, max 3, latest 3",
        description: "request latency trend",
      },
    });

    const forced = Sparkline({
      columns: 20,
      forceCell: true,
      series: [1, 2, 3],
    });
    expect(forced.children[0]?.kind).toBe("text");
  });

  it("uses the bounded empty label when every sample is missing", () => {
    const sparkline = Sparkline({
      columns: 20,
      emptyLabel: "waiting for telemetry",
      series: [null],
    });
    expect(textContent(sparkline)).toBe("waiting for telemetry");
    expect(sparkline.props).toMatchObject({
      semantics: { value: "waiting for telemetry", description: "waiting for telemetry" },
    });
  });
});
