// Regression lock for the probe matrix on the Kitty (pixel) route: every row recorded in
// fixtures/tailwind-probe/baseline-kitty.json must keep passing in a real application on a
// pseudo-terminal that answers like a Kitty terminal. After a fix, record the new baseline with
// SYTUI_TEST_PROBE_UPDATE_BASELINE=1.
import { describe, expect, it } from "vitest";
import { measure, readBaseline } from "./fixtures/tailwind-probe/harness.ts";
import { kittyTerminalSkip } from "./fixtures/tailwind-probe/kitty-terminal.mjs";

// The native host's pseudo-terminal is POSIX; the Windows gate keeps the cell-route lock.
const skip =
  process.platform === "win32" || (await kittyTerminalSkip()) !== false;

describe("frozen Tailwind probe matrix on the Kitty route", () => {
  it.skipIf(skip)(
    "keeps every baseline row passing",
    async () => {
      const measured = await measure("kitty");
      process.stdout.write(
        `${JSON.stringify({ ...measured.totals, families: measured.families, reportPath: measured.reportPath }, null, 2)}\n`,
      );
      expect(
        readBaseline("kitty").filter(
          (name) => !measured.passing.includes(name),
        ),
        `regressed rows; report: ${measured.reportPath}`,
      ).toEqual([]);
    },
    300_000,
  );
});
