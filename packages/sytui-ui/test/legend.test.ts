import { describe, expect, it } from "vitest";

import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";
import { KeyboardLegend } from "../src/legend.ts";

function requireText(value: unknown): string {
  expect(typeof value).toBe("string");
  return String(value);
}

function expectFrameLinesBounded(rendered: NativeRendered, columns: number): void {
  const rowEnds = new Map<number, number>();
  for (const span of rendered.cellFrame.spans) {
    const end = span.startColumn + span.width;
    rowEnds.set(span.row, Math.max(rowEnds.get(span.row) ?? 0, end));
  }
  for (const end of rowEnds.values()) expect(end).toBeLessThanOrEqual(columns);
}

describe("@sytui/ui keyboard legend", () => {
  it.each(["界", "a\u0301", "👩‍💻", "क्ष", "กำ"])(
    "wraps %s without exceeding 1-20 cells in native layout",
    (sample) => {
      for (let columns = 1; columns <= 20; columns += 1) {
        const rendered = requireRender(
          renderNative(
            KeyboardLegend({
              columns,
              items: [{ keys: ["Enter"], label: `${sample} shortcut` }],
            }),
            {
              viewport: { columns, rows: 8 },
              unicodeProfile: "sytui-unicode-17-narrow-v1",
            },
          ),
        );
        expect(rendered.cellFrame.columns).toBe(columns);
        expectFrameLinesBounded(rendered, columns);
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

  it("keeps lines bounded under the CJK-wide native profile", () => {
    const rendered = requireRender(
      renderNative(
        KeyboardLegend({
          columns: 5,
          unicodeProfile: "sytui-unicode-17-cjk-wide-v1",
          items: [{ keys: ["·"], label: "action" }],
        }),
        {
          viewport: { columns: 5, rows: 8 },
          unicodeProfile: "sytui-unicode-17-cjk-wide-v1",
        },
      ),
    );
    expectFrameLinesBounded(rendered, 5);
    expect(rendered.cellFrame.spans.some((span) => span.text === "·")).toBe(true);
  });
});
