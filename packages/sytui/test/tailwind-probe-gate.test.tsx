// The C3 exit gate: >= 90% of the eligible C3 rows render-verified. It is off until the
// coordinator enables it at C3 exit with SYTUI_TEST_PROBE_GATE=1 (it still fails on dev today).
import { describe, expect, it } from "vitest";
import { measure } from "./fixtures/tailwind-probe/harness.ts";

describe("Tailwind probe C3 gate", () => {
  it.skipIf(process.env.SYTUI_TEST_PROBE_GATE !== "1")(
    "render-verifies at least 90% of C3 rows on native cells",
    async () => {
      const measured = await measure();
      expect(
        measured.totals.c3Ratio,
        `C3 native cell coverage; full matrix: ${measured.reportPath}`,
      ).toBeGreaterThanOrEqual(0.9);
    },
    300_000,
  );
});
