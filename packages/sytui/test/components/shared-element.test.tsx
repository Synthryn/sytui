import { describe, expect, it } from "vitest";
import { movingRect } from "../../src/components/shared-element-transition/shared-element.ts";

describe("movingRect", () => {
  const from = { column: 0, row: 0, width: 4, height: 1 };
  const to = { column: 20, row: 2, width: 8, height: 1 };

  it("starts where the element was and ends where it is laid out", () => {
    expect(movingRect(from, to, 0)).toEqual(from);
    expect(movingRect(from, to, 1)).toEqual(to);
    expect(movingRect(from, to, 3)).toEqual(to);
  });

  it("is between the two part way, so an interrupted move never starts ahead of itself", () => {
    expect(movingRect(from, to, 0.5)).toEqual({ column: 10, row: 1, width: 6, height: 1 });
    expect(movingRect(from, to, 0.25).column).toBeLessThan(5);
  });
});
