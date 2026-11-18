import { createCellSurface, type CellSurfaceFrame } from "../../src/core/cell-surface.ts";
import { contractErrorContext, contractFailure } from "../../src/spec/index.ts";
import { describe, expect, it } from "vitest";

import { mountCellSurface, resolveViewportElement } from "../../src/jsx/index.ts";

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
  spec: { contractId: "CellFrame", revision: "0.6" },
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
  it("keeps forced-cell fallback on the existing custom-surface lifecycle", () => {
    const mounted = mountCellSurface(requiredSurface(), { fallback: "unavailable" });
    expect(resolveViewportElement(mounted, { viewport: { columns: 3, rows: 2 } })).toMatchObject({
      kind: "custom-surface",
      props: { alt: "cell", protocol: "demo.cell" },
      children: [{ kind: "text", props: { text: "unavailable" } }],
    });
  });

  it("binds admission to the CellSurface bounds instead of the host viewport", () => {
    let admittedViewport: { readonly columns: number; readonly rows: number } | undefined;
    const mounted = mountCellSurface(requiredSurface(), {
      fallback: "unavailable",
      nativeAdmission: (descriptor) => {
        admittedViewport = descriptor.context.viewport;
        return contractFailure({
          class: "invalid-input",
          code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
          context: contractErrorContext(),
          expected: ["a native snapshot"],
          operation: "boundary.parse",
          received: ["test"],
          remedy: "retry",
        });
      },
    });
    const resolved = resolveViewportElement(mounted, { viewport: { columns: 20, rows: 8 } });
    expect(admittedViewport).toEqual({ columns: 1, rows: 1 });
    expect(resolved.props.style).toMatchObject({
      layout: {
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 1 },
      },
    });
  });
});
