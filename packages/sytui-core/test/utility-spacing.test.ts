import { describe, expect, it } from "vitest";

import {
  MAX_SPACING_TOKEN_BYTES,
  parseSpacingUtility,
  validateSpacingUtility,
} from "../src/utility-spacing.ts";

describe("Tailwind spacing utility family", () => {
  it("maps positive directional margin and padding to layout properties", () => {
    expect(parseSpacingUtility("m-4")).toMatchObject({
      kind: "margin",
      axis: "all",
      property: "margin",
      value: { kind: "cells", value: 4 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("mx-2")).toMatchObject({
      kind: "margin",
      axis: "inline",
      property: "margin-inline",
      value: { kind: "cells", value: 2 },
    });
    expect(parseSpacingUtility("pbs-px")).toMatchObject({
      kind: "padding",
      property: "padding-block-start",
      value: { kind: "cells", value: 1 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("p-[12px]")).toMatchObject({
      kind: "padding",
      value: { kind: "cells", value: 12 },
      support: "exact-cell",
    });
  });

  it("keeps negative, automatic, and fractional values explicit", () => {
    expect(parseSpacingUtility("-m-4")).toMatchObject({
      support: "unsupported",
      reason: "negative margins are not representable by unsigned terminal insets",
    });
    expect(parseSpacingUtility("m-auto")).toMatchObject({
      support: "unsupported",
      reason: "automatic margins require runtime flex distribution",
    });
    expect(parseSpacingUtility("m-1/2")).toMatchObject({
      value: { kind: "fraction", numerator: 1, denominator: 2 },
      support: "unsupported",
    });
    expect(parseSpacingUtility("-p-1")).toMatchObject({ support: "unsupported" });
  });

  it("resolves bounded theme values and rejects recursive or non-cell values", () => {
    const theme = {
      spacing: { card: "4", fluid: "1rem", alias: "card" },
      tokens: { inset: "25%" },
    } as const;
    expect(parseSpacingUtility("m-card", { theme })).toMatchObject({
      value: { kind: "theme", name: "card", value: "4" },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("p-fluid", { theme })).toMatchObject({
      value: { kind: "theme", name: "fluid", value: "1rem" },
      support: "unsupported",
    });
    expect(parseSpacingUtility("m-inset", { theme })).toMatchObject({
      value: { kind: "theme", name: "inset", value: "25%" },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("m-missing", { theme })).toMatchObject({
      support: "unsupported",
    });
  });

  it("approximates selector spacing and classifies divide semantics", () => {
    expect(parseSpacingUtility("space-x-2")).toMatchObject({
      kind: "space",
      property: "space-inline",
      value: { kind: "cells", value: 2 },
      support: "approximated-cell-fallback",
      fallback: "space-inline",
    });
    expect(parseSpacingUtility("-space-y-px")).toMatchObject({ support: "unsupported" });
    expect(parseSpacingUtility("space-x-reverse")).toMatchObject({
      support: "approximated-cell-fallback",
      value: null,
    });
    expect(parseSpacingUtility("divide-x")).toMatchObject({
      property: "divide-inline",
      value: { kind: "cells", value: 1 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("divide-y-[2px]")).toMatchObject({
      value: { kind: "cells", value: 2 },
      support: "exact-cell",
    });
    expect(parseSpacingUtility("divide-dashed")).toMatchObject({
      property: "divide-style",
      support: "unsupported",
    });
    expect(parseSpacingUtility("divide-red-500")).toMatchObject({
      property: "divide-color",
      support: "approximated-cell-fallback",
    });
    expect(parseSpacingUtility("divide-opacity-50")).toMatchObject({
      property: "divide-opacity",
      support: "unsupported",
    });
  });

  it("is bounded and does not claim neighboring families", () => {
    expect(validateSpacingUtility("m-4")).toBe(true);
    expect(validateSpacingUtility("gap-4")).toBe(false);
    expect(parseSpacingUtility(`m-${"1".repeat(MAX_SPACING_TOKEN_BYTES)}`)).toBeUndefined();
    expect(parseSpacingUtility("m-4 extra")).toBeUndefined();
    expect(parseSpacingUtility("divide-x-1/2")).toMatchObject({ support: "unsupported" });
  });
});
