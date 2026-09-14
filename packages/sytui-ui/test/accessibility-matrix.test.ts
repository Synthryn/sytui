import { describe, expect, it } from "vitest";

import {
  assertCatalogueViewport,
  assertControlStateMatrix,
  assertCustomSurfaceMatrix,
} from "./accessibility-matrix-support.ts";

const VIEWPORTS = [
  { columns: 20, rows: 8 },
  { columns: 40, rows: 8 },
  { columns: 80, rows: 8 },
  { columns: 120, rows: 8 },
] as const;

describe("catalogue accessibility matrix", () => {
  it.each(VIEWPORTS)("keeps every catalogue example bounded at $columns columns", (viewport) => {
    expect(assertCatalogueViewport(viewport.columns, viewport.rows)).toBeGreaterThan(0);
  });

  it("keeps enabled and disabled control routes aligned with accessibility state", () => {
    expect(assertControlStateMatrix()).toBeGreaterThan(0);
  });

  it("keeps app-local custom surfaces semantic and bounded at the narrow boundary", () => {
    expect(assertCustomSurfaceMatrix()).toContain("status: ready");
  });
});
