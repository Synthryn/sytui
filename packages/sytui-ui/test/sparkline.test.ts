import { afterEach, describe, expect, it } from "vitest";

import {
  CustomPaint,
  clearCustomPaintReferences,
  createCustomPaintReference,
  createElement,
  releaseCustomPaintReference,
  type UIElement,
} from "@sytui/jsx";
import type { CustomPaintNode } from "@sytui/core";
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
  afterEach(() => clearCustomPaintReferences());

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

  it("accepts only retained CustomPaint references and falls back on stale or malformed input", () => {
    const node = customPaintNode();
    const valid = CustomPaint({ node });
    const staleReference = createCustomPaintReference({
      ...node,
      id: "charts.sparkline.stale",
    });
    expect(releaseCustomPaintReference(staleReference)).toBe(true);
    const stale = createElement("custom-paint", { reference: staleReference });
    const malformed = createElement("custom-paint", {
      reference: { id: "sparkline", revision: 1 },
    });

    expect(Sparkline({ columns: 20, customPaint: valid, series: [1, 2] }).children[0]).toBe(valid);
    expect(Sparkline({ columns: 20, customPaint: stale, series: [1, 2] }).children[0]?.kind).toBe(
      "text",
    );
    expect(
      Sparkline({ columns: 20, customPaint: malformed, series: [1, 2] }).children[0]?.kind,
    ).toBe("text");
    expect(
      Sparkline({ columns: 20, customPaint: valid, forceCell: true, series: [1, 2] }).children[0]
        ?.kind,
    ).toBe("text");
  });
});

function customPaintNode(): CustomPaintNode {
  const color = { red: 1, green: 2, blue: 3 };
  return {
    bounds: { height: 1, width: 2, x: 0, y: 0 },
    clip: { height: 1, width: 2, x: 0, y: 0 },
    contractId: "sytui.custom-paint",
    damage: { height: 1, width: 2, x: 0, y: 0 },
    fallback: { cell: { color, kind: "solid" }, kind: "cell" },
    id: "charts.sparkline.test",
    kind: "custom-paint",
    payload: { color, kind: "solid" },
    payloadKind: "solid",
    requiredCapability: null,
    registered: true,
    revision: "0.1",
    semantics: { label: "sparkline", role: "graphic" },
    usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 9, textBytes: 0 },
    visibleBounds: { height: 1, width: 2, x: 0, y: 0 },
  };
}
