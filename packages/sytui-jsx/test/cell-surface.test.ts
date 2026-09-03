import { createCellSurface, type CellSurfaceFrame } from "@sytui/core";
import { describe, expect, it } from "vitest";

import { mountCellSurface, resolveViewportElement } from "../src/index.ts";

const DIGEST = "0".repeat(64);
const frame: CellSurfaceFrame = {
  cells: [{ kind: "head", spanId: "1" }],
  columns: 1,
  cursor: null,
  frameHash: DIGEST,
  frameId: "1",
  links: [],
  rows: 1,
  sceneRevision: "1",
  spans: [
    {
      id: "1",
      linkId: null,
      row: 0,
      semanticOwner: "1",
      sourceEnd: null,
      sourceStart: null,
      startColumn: 0,
      styleId: "1",
      text: "A",
      width: 1,
      hitOwner: null,
    },
  ],
  spec: { contractId: "CellFrame", revision: "0.2" },
  styles: [{ attributes: [], background: "default", foreground: "default", id: "1" }],
  themeProfileHash: DIGEST,
  unicodeProfileHash: DIGEST,
};

function requiredSurface() {
  const result = createCellSurface({ alt: "cell", frame, protocol: "demo.cell" });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("mountCellSurface", () => {
  it("uses the existing custom-surface viewport and fallback lifecycle", () => {
    const mounted = mountCellSurface(requiredSurface(), { fallback: "unavailable" });
    expect(resolveViewportElement(mounted, { viewport: { columns: 3, rows: 2 } })).toMatchObject({
      kind: "custom-surface",
      props: { alt: "cell", protocol: "demo.cell" },
      children: [{ kind: "text", props: { text: "unavailable" } }],
    });
  });
});
