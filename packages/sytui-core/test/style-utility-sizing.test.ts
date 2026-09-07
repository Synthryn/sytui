import { describe, expect, it } from "vitest";

import {
  applySizingUtility,
  resolveSizingUtility,
  SizingUtilityError,
  type SizingResolution,
} from "../src/style-utility-sizing.ts";
import { createMutableStyle } from "../src/style-utilities.ts";

function requireResolved(result: SizingResolution) {
  if (result.kind !== "resolved") throw new Error(result.diagnostic?.code ?? result.kind);
  return result;
}

describe("sizing utility family", () => {
  it.each([
    ["w-20", "width", { kind: "cells", value: 20 }],
    ["h-auto", "height", { kind: "auto" }],
    ["w-full", "width", { kind: "percent", basisPoints: 10_000 }],
    ["w-1/2", "width", { kind: "percent", basisPoints: 5_000 }],
  ] as const)("maps %s to the existing typed length", (utility, property, value) => {
    const result = requireResolved(resolveSizingUtility(utility));
    expect(result.property).toBe(property);
    expect(result.declarations[0]?.value).toEqual(value);
  });

  it("applies exact width, height, size, and cell-bounded minimum values", () => {
    const style = createMutableStyle();

    expect(applySizingUtility(style, "size-20")).toBe(true);
    expect(applySizingUtility(style, "min-w-2")).toBe(true);
    expect(applySizingUtility(style, "min-h-3")).toBe(true);
    expect(style.layout.width).toEqual({ kind: "cells", value: 20 });
    expect(style.layout.height).toEqual({ kind: "cells", value: 20 });
    expect(style.layout.minWidth).toBe(2);
    expect(style.layout.minHeight).toBe(3);
  });

  it("resolves declared theme spacing and custom properties", () => {
    const theme = {
      spacing: { card: "24", compact: { kind: "cells", value: 3 } },
      variables: { "--panel-width": "50%" },
    } as const;

    expect(resolveSizingUtility("w-card", theme).declarations[0]?.value).toEqual({
      kind: "cells",
      value: 24,
    });
    expect(resolveSizingUtility("w-(--panel-width)", theme).declarations[0]?.value).toEqual({
      kind: "percent",
      basisPoints: 5_000,
    });
    expect(
      resolveSizingUtility("w-[theme(spacing.compact)]", theme).declarations[0]?.value,
    ).toEqual({
      kind: "cells",
      value: 3,
    });
  });

  it("keeps arbitrary terminal-safe values and rejects unresolved theme values explicitly", () => {
    expect(resolveSizingUtility("w-[50%]").declarations[0]?.value).toEqual({
      kind: "percent",
      basisPoints: 5_000,
    });
    expect(resolveSizingUtility("w-[1fr]").declarations[0]?.value).toEqual({
      kind: "fraction",
      weight: 1,
    });
    const unresolved = resolveSizingUtility("w-(--missing)");
    expect(unresolved.kind).toBe("diagnostic");
    expect(unresolved.diagnostic).toMatchObject({
      code: "SYTUI_THEME_UNRESOLVED",
      property: "width",
      utility: "w-(--missing)",
    });
  });

  it("reports viewport and container-relative sizing as explicit cell approximations or diagnostics", () => {
    const viewport = resolveSizingUtility("w-screen");
    expect(viewport.kind).toBe("approximated");
    expect(viewport.approximation).toEqual({ kind: "percent", basisPoints: 10_000 });
    expect(viewport.diagnostic?.code).toBe("SYTUI_STYLE_MAPPING_CELL_FALLBACK");

    const container = resolveSizingUtility("w-[50cqw]");
    expect(container.kind).toBe("diagnostic");
    expect(container.diagnostic?.code).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
  });

  it("retains aspect-ratio as a stable unsupported diagnostic", () => {
    const result = resolveSizingUtility("aspect-video");
    expect(result.kind).toBe("diagnostic");
    expect(result.property).toBe("aspect-ratio");
    expect(result.diagnostic?.code).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
  });

  it("does not collapse logical sizing onto a physical axis", () => {
    const result = resolveSizingUtility("inline-size-20");
    expect(result.kind).toBe("diagnostic");
    expect(result.property).toBe("inline-size");
    expect(result.diagnostic?.code).toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
  });

  it("does not pretend max or non-cell minimum values are mutable StyleIR fields", () => {
    const style = createMutableStyle();
    expect(() => applySizingUtility(style, "max-w-20")).toThrow(SizingUtilityError);
    expect(() => applySizingUtility(style, "min-w-full")).toThrow(SizingUtilityError);
    expect(style.layout.minWidth).toBeNull();
  });

  it("keeps 20-column cell sizing bounded", () => {
    const style = createMutableStyle();
    applySizingUtility(style, "w-20");
    expect(style.layout.width).toEqual({ kind: "cells", value: 20 });
  });
});
