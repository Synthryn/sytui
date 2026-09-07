import { describe, expect, it } from "vitest";

import {
  applyFlexGridUtility,
  createFlexGridStyle,
  validateFlexGridUtility,
} from "../src/utility-flex-grid.ts";

describe("flex/grid utility family", () => {
  it("maps flex direction, wrapping, weights, order, alignment, and gaps", () => {
    const style = createFlexGridStyle();

    for (const utility of [
      "flex-row-reverse",
      "flex-wrap",
      "grow-2",
      "shrink-1",
      "basis-1/2",
      "-order-1",
      "items-center",
      "justify-between",
      "content-around",
      "gap-x-2",
      "gap-y-[3c]",
    ]) {
      expect(validateFlexGridUtility(utility)).toBe(true);
      expect(applyFlexGridUtility(style, utility)).toBe(true);
    }

    expect(style).toMatchObject({
      flexDirection: "row-reverse",
      flexWrap: "wrap",
      flexGrow: 2,
      flexShrink: 1,
      flexBasis: { kind: "percent", basisPoints: 5_000 },
      order: -1,
      alignItems: "center",
      justifyContent: "space-between",
      alignContent: "space-around",
      columnGap: 2,
      rowGap: 3,
    });
  });

  it("retains bounded arbitrary grid tracks and placement", () => {
    const style = createFlexGridStyle();

    applyFlexGridUtility(style, "grid-cols-3");
    applyFlexGridUtility(style, "grid-rows-[minmax(1c_2c)_1fr]");
    applyFlexGridUtility(style, "grid-flow-col-dense");
    applyFlexGridUtility(style, "col-span-2");
    applyFlexGridUtility(style, "row-start-2");

    expect(style.gridTemplateColumns).toBe("repeat(3,minmax(0,1fr))");
    expect(style.gridTemplateRows).toBe("minmax(1c 2c) 1fr");
    expect(style.gridAutoFlow).toBe("column-dense");
    expect(style.gridColumnEnd).toEqual({ kind: "span", value: 2 });
    expect(style.gridRowStart).toEqual({ kind: "line", value: 2 });
  });

  it("does not silently accept unsupported shorthand or unsafe browser values", () => {
    expect(validateFlexGridUtility("flex-1")).toBe(true);
    expect(() => validateFlexGridUtility("grid-cols-subgrid")).toThrow(/subgrid/iu);
    expect(() => validateFlexGridUtility("grid-cols-[var(--tracks)]")).toThrow(
      /SYTUI_REQUIRED_FEATURE_UNAVAILABLE/iu,
    );
    expect(validateFlexGridUtility("text-center")).toBe(false);
  });
});
