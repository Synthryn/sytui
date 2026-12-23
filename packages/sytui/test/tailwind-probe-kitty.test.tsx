// Every row fixtures/tailwind-probe/baseline-kitty.json records as working must keep working on a
// pseudo-terminal that answers like Kitty. Record a new baseline with
// SYTUI_TEST_PROBE_UPDATE_BASELINE=1.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openMatrix,
  probedRows,
  readBaseline,
  VERDICTS,
  type Matrix,
} from "./fixtures/tailwind-probe/harness.ts";
import { kittyTerminalSkip } from "./fixtures/tailwind-probe/kitty-terminal.mjs";

// The native host's pseudo-terminal is POSIX; the Windows gate keeps the cell-route lock.
const skip = process.platform === "win32" || (await kittyTerminalSkip()) !== false;
const baseline = readBaseline("kitty");
const rows = probedRows("kitty");
const works = (row: (typeof rows)[number]): boolean => baseline.get(row.className) === "works";

describe.skipIf(skip)("Tailwind probe matrix on the Kitty route", () => {
  let matrix: Matrix;
  beforeAll(async () => {
    matrix = await openMatrix("kitty");
  });
  afterAll(() => matrix.close());

  it.for(rows.filter(works))("$className works", async (row, { signal }) => {
    const { verdict, failure } = await matrix.probe(row, signal);
    expect(verdict, failure).toBe("works");
  });

  // A real terminal runs on wall time: on a slow machine a late change can pass for a delayed one,
  // so these rows are measured for the report and promise no exact verdict.
  it.for(rows.filter((row) => !works(row)))("$className is measured", async (row, { signal }) => {
    const { verdict } = await matrix.probe(row, signal);
    expect(VERDICTS).toContain(verdict);
  });
});
