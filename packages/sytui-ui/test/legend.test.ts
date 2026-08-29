import { describe, expect, it } from "vitest";

import { graphemeMetrics, graphemeSegments } from "@sytui/controllers";
import { KeyboardLegend } from "../src/legend.ts";

function requireText(value: unknown): string {
  expect(typeof value).toBe("string");
  return String(value);
}

function measuredLegendWidth(value: string): number {
  return graphemeMetrics(value).widths.reduce((total, width) => total + width, 0);
}

describe("@sytui/ui keyboard legend", () => {
  it.each(["界", "a\u0301", "👩‍💻", "क्ष", "กำ"])(
    "wraps %s without exceeding 1-20 cells",
    (sample) => {
      for (let columns = 1; columns <= 20; columns += 1) {
        const legend = KeyboardLegend({
          columns,
          items: [{ keys: ["Enter"], label: `${sample} shortcut` }],
        });
        const item = legend.children[0];
        const text = requireText(item?.children[0]?.props.text);
        for (const line of text.split("\n")) {
          expect(measuredLegendWidth(line)).toBeLessThanOrEqual(columns);
          expect(
            graphemeSegments(line)
              .map((segment) => segment.text)
              .join(""),
          ).toBe(line);
        }
      }
    },
  );

  it.each(["界", "a\u0301", "👩‍💻", "क्ष", "กำ"])(
    "preserves %s when the legend has enough cells",
    (sample) => {
      const legend = KeyboardLegend({
        columns: 20,
        items: [{ keys: ["Enter"], label: `${sample} shortcut` }],
      });
      const text = requireText(legend.children[0]?.children[0]?.props.text);
      expect(text).toContain(sample);
    },
  );

  it("accepts an explicit wide profile for ambiguous characters", () => {
    const wide = KeyboardLegend({
      columns: 5,
      unicodeProfile: "sytui-unicode-17-cjk-wide-v1",
      items: [{ keys: ["·"], label: "action" }],
    });
    const text = requireText(wide.children[0]?.children[0]?.props.text);
    for (const line of text.split("\n")) {
      expect(measuredLegendWidth(line)).toBeLessThanOrEqual(5);
      expect(
        graphemeSegments(line)
          .map((segment) => segment.text)
          .join(""),
      ).toBe(line);
    }
    expect(text).toContain("·");
  });

  it("uses the selected profile when wrapping ambiguous characters", () => {
    const narrow = KeyboardLegend({
      columns: 4,
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      items: [{ keys: ["·"], label: "go" }],
    });
    const wide = KeyboardLegend({
      columns: 4,
      unicodeProfile: "sytui-unicode-17-cjk-wide-v1",
      items: [{ keys: ["·"], label: "go" }],
    });

    expect(requireText(narrow.children[0]?.children[0]?.props.text)).toBe("· go");
    expect(requireText(wide.children[0]?.children[0]?.props.text)).toBe("·\ngo");
  });
});
