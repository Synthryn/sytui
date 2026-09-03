import { describe, expect, it } from "vitest";

import {
  createCellSurface,
  type CellSurface,
  type CellSurfaceFrame,
  type CustomSurfaceRenderDescriptor,
} from "../src/index.ts";

const DIGEST = "0".repeat(64);

function frame(text: string, frameId = "1"): CellSurfaceFrame {
  return {
    cells: [
      { kind: "head", spanId: "1" },
      { headOffset: 1, kind: "continuation", spanId: "1" },
      { kind: "empty", linkId: null, styleId: "1" },
      { kind: "empty", linkId: null, styleId: "1" },
    ],
    columns: 4,
    cursor: { column: 1, row: 0, shape: "bar", visible: true },
    frameHash: DIGEST,
    frameId,
    links: [],
    rows: 1,
    sceneRevision: frameId,
    spans: [
      {
        id: "1",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 0,
        styleId: "1",
        text,
        width: 2,
        hitOwner: "3",
      },
    ],
    spec: { contractId: "CellFrame", revision: "0.2" },
    styles: [{ attributes: ["bold"], background: "default", foreground: "cyan", id: "1" }],
    themeProfileHash: DIGEST,
    unicodeProfileHash: DIGEST,
  };
}

function requiredSurface(result: ReturnType<typeof createCellSurface>): CellSurface {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function descriptor(surface: CellSurface): CustomSurfaceRenderDescriptor {
  const result = surface.render(null, { columns: 4, rows: 1 });
  if (!result.ok || result.value.kind !== "custom-surface-render") {
    throw new Error("expected a render descriptor");
  }
  return result.value;
}

describe("CellSurface facade", () => {
  it("maps one complete CellFrame into one native semantic batch", () => {
    const surface = createCellSurface({
      alt: "cell surface",
      frame: frame("界"),
      protocol: "demo.cell",
    });
    const value = requiredSurface(surface);

    expect(value.bounds).toEqual({ columns: 4, rows: 1 });
    expect(value.cursor).toEqual({ column: 1, row: 0, shape: "bar", visible: true });
    expect(descriptor(value).content).toEqual({
      cells: [],
      runs: [
        {
          column: 0,
          hitOwner: "3",
          row: 0,
          semanticOwner: "2",
          style: { attributes: ["bold"], background: "default", foreground: "cyan" },
          text: "界",
        },
      ],
    });
  });

  it("replaces frames as a batch and keeps cleanup deterministic", () => {
    let disposed = 0;
    const surface = createCellSurface({
      alt: "replaceable",
      frame: frame("界"),
      onDispose: () => {
        disposed += 1;
      },
      protocol: "demo.replace",
    });
    const value = requiredSurface(surface);

    expect(value.replace(frame("好", "2"))).toMatchObject({ ok: true });
    expect(descriptor(value).content.runs[0]?.text).toBe("好");
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(disposed).toBe(1);
    expect(value.replace(frame("坏", "3"))).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
  });

  it("returns canonical frame errors before creating a surface", () => {
    const invalid = { ...frame("界"), cells: [] };
    expect(
      createCellSurface({ alt: "invalid", frame: invalid, protocol: "demo.invalid" }),
    ).toMatchObject({ error: { code: "SYTUI_CROSS_REFERENCE_INVALID" }, ok: false });
  });
});
