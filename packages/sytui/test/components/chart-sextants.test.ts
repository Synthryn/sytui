import { describe, expect, it } from "vitest";

import { renderChartCells } from "../../src/components/chart/chart-cell-renderer.ts";
import { normalizeChart } from "../../src/components/chart/chart-model.ts";
import { drawsSextants } from "../../src/react/root-context.ts";

const rising = normalizeChart([
  {
    id: "visits",
    kind: "bar",
    points: [
      { label: "a", value: 1 },
      { label: "b", value: 7 },
      { label: "c", value: 24 },
    ],
  },
]);

function line(id: string, values: readonly number[]) {
  const points = values.map((value, x) => ({ label: String(x), value }));
  return { id, kind: "line" as const, points };
}

describe("sextant charts", () => {
  it("draws lines in sextants, and bars in the block characters that end at an eighth", () => {
    const options = { height: 5, showAxes: false, width: 24 } as const;
    const bars = renderChartCells(rising, { ...options, mode: "sextants" });
    expect(bars).toEqual(renderChartCells(rising, { ...options, mode: "blocks" }));
    const lines = normalizeChart([line("up", [1, 5, 2])]);
    const drawn = renderChartCells(lines, { ...options, mode: "sextants" }).join("\n");
    expect(drawn).toMatch(/[\u{1fb00}-\u{1fb3b}]/u);
  });

  it("keeps a marker on each line so two series stay apart without colour", () => {
    const model = normalizeChart([line("up", [1, 2, 3]), line("down", [3, 2, 1])]);
    const drawn = renderChartCells(model, { height: 6, mode: "sextants", width: 30 }).join("\n");
    expect(drawn).toContain("●");
    expect(drawn).toContain("◆");
    expect(drawn).toContain("┤");
  });

  it("draws ASCII for a profile without block characters", () => {
    const drawn = renderChartCells(rising, { mode: "sextants", profile: "ascii" }).join("");
    expect(drawn).toMatch(/^[\u0020-\u007e]*$/u);
    expect(drawn).toContain("#");
  });

  it("is chosen only for a terminal that said it draws them", () => {
    const named = { source: "test", value: "kitty" } as const;
    expect(drawsSextants({ ...named, confidence: "observed" })).toBe(true);
    expect(drawsSextants({ ...named, confidence: "declared" })).toBe(false);
    expect(drawsSextants({ ...named, confidence: "observed", value: "apple" })).toBe(false);
  });
});
