import { describe, expect, it } from "vitest";

import { applyFlexGridUtility, validateFlexGridUtility } from "../../src/core/utility-flex-grid.ts";

function requireUnsupported(operation: () => unknown): void {
  let cause: unknown;
  try {
    operation();
  } catch (caught: unknown) {
    cause = caught;
  }
  expect(cause).toMatchObject({ code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" });
}

describe("flex/grid utility family", () => {
  it("leaves existing layout-family ownership to the layout utility", () => {
    const target = { unchanged: true };

    for (const utility of [
      "row",
      "col",
      "flex-row",
      "flex-col",
      "grow",
      "gap-2",
      "justify-start",
      "justify-center",
      "justify-end",
      "justify-between",
      "justify-around",
      "justify-evenly",
      "items-start",
      "items-center",
      "items-end",
      "items-stretch",
      "grow-0",
      "grow-2",
      "shrink",
      "shrink-0",
      "basis-4",
      "basis-auto",
    ]) {
      expect(validateFlexGridUtility(utility)).toBe(false);
      expect(applyFlexGridUtility(target, utility)).toBe(false);
    }
    expect(target).toEqual({ unchanged: true });
  });

  it("reports every recognized flex/grid mapping absent from current StyleIR", () => {
    const target = { unchanged: true };
    const utilities = [
      "flex",
      "inline-flex",
      "grid",
      "flex-wrap",
      "flex-1",
      "order-1",
      "content-around",
      "self-end",
      "place-items-center",
      "gap-x-0",
      "gap-x-2",
      "gap-y-px",
      "grid-cols-3",
      "grid-rows-[repeat(2,1fr)]",
      "grid-flow-row-dense",
      "auto-cols-fr",
      "col-start-2",
      "col-end-3",
      "col-span-2",
      "col-span-full",
      "col-auto",
      "row-start-2",
      "row-end-3",
      "row-span-2",
      "row-span-full",
      "row-auto",
    ];

    for (const utility of utilities) {
      requireUnsupported(() => validateFlexGridUtility(utility));
      requireUnsupported(() => applyFlexGridUtility(target, utility));
      expect(target).toEqual({ unchanged: true });
    }
  });

  it("does not collapse inline display or placement shorthands", () => {
    const target = { columnStart: 1, columnEnd: 2, rowStart: 1, rowEnd: 2 };
    for (const utility of ["inline-grid", "col-span-full", "row-auto"]) {
      requireUnsupported(() => applyFlexGridUtility(target, utility));
    }
    expect(target).toEqual({ columnStart: 1, columnEnd: 2, rowStart: 1, rowEnd: 2 });
  });

  it("does not claim unrelated utilities", () => {
    expect(validateFlexGridUtility("text-center")).toBe(false);
    expect(applyFlexGridUtility({}, "text-center")).toBe(false);
  });
});
