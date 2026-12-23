// Every row fixtures/tailwind-probe/baseline.json records as working must stay recognised, lowered
// without diagnostic, admitted and render-verified against a contrasting control. Record a new
// baseline with SYTUI_TEST_PROBE_UPDATE_BASELINE=1.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openMatrix,
  probedRows,
  readBaseline,
  type Matrix,
} from "./fixtures/tailwind-probe/harness.ts";

const baseline = readBaseline("cell");

describe("Tailwind probe matrix", () => {
  let matrix: Matrix;
  beforeAll(async () => {
    matrix = await openMatrix("cell");
  });
  afterAll(() => matrix.close());

  it("measures every row the baseline holds", () => {
    const names = probedRows("cell").map((row) => row.className);
    expect(new Set(baseline.keys())).toEqual(new Set(names));
  });

  it.for(probedRows("cell"))("$className", async (row, { signal }) => {
    const { verdict, failure } = await matrix.probe(row, signal);
    expect(verdict, failure).toBe(baseline.get(row.className));
  });
});
