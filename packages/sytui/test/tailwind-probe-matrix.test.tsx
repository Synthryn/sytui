// A row in fixtures/tailwind-probe/baseline.json passes when it is recognised, lowered without
// diagnostic, admitted and render-verified against a contrasting control. Record a new baseline with
// SYTUI_TEST_PROBE_UPDATE_BASELINE=1.
import { describe, expect, it } from "vitest";
import { measure, readBaseline } from "./fixtures/tailwind-probe/harness.ts";
import { inventory } from "./fixtures/tailwind-probe/inventory.ts";

describe("frozen Tailwind probe matrix", () => {
  it("keeps every baseline row passing", async () => {
    const measured = await measure();
    const baseline = readBaseline();
    const names = inventory.map((row) => row.className);
    expect(
      baseline.filter((name) => !names.includes(name)),
      "baseline rows missing from the inventory",
    ).toEqual([]);
    expect(
      baseline.filter((name) => !measured.passing.includes(name)),
      `regressed rows; report: ${measured.reportPath}`,
    ).toEqual([]);
  }, 300_000);
});
