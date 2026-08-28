import { describe, expect, it } from "vitest";

import { graphemeSegments } from "@sytui/controllers";
import { KeyboardLegend } from "../src/legend.ts";

function requireText(value: unknown): string {
  expect(typeof value).toBe("string");
  return String(value);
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
          expect(
            graphemeSegments(line)
              .map((segment) => segment.text)
              .join(""),
          ).toBe(line);
          expect(graphemeSegments(line).some((segment) => segment.text === sample)).toBe(true);
        }
      }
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
      expect(
        graphemeSegments(line)
          .map((segment) => segment.text)
          .join(""),
      ).toBe(line);
      expect(graphemeSegments(line).some((segment) => segment.text === "·")).toBe(true);
    }
  });
});
