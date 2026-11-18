import { describe, expect, it } from "vitest";

import {
  createCellSurface,
  type CellSurface,
  type CellSurfaceFrame,
} from "../../src/core/cell-surface.ts";
import { type CustomSurfaceRenderDescriptor } from "../../src/core/custom-surface.ts";
import { at } from "../../src/runtime/indexed.ts";

const DIGEST = "0".repeat(64);

function frame(text: string, frameId = "1"): CellSurfaceFrame {
  return {
    cells: [
      { kind: "head", spanId: "1" },
      { headOffset: 1, kind: "continuation", spanId: "1" },
      { kind: "empty", linkId: null, styleId: "2" },
      { kind: "empty", linkId: null, styleId: "2" },
    ],
    columns: 4,
    cursor: null,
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
    spec: { contractId: "CellFrame", revision: "0.6" },
    styles: [
      { attributes: ["bold"], background: "default", foreground: "cyan", id: "1" },
      { attributes: [], background: "default", foreground: "default", id: "2" },
    ],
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
    expect(value.cursor).toBeNull();
    const rendered = descriptor(value);
    expect(rendered.context.viewport).toEqual({ columns: 4, rows: 1 });
    expect(rendered.content).toEqual({
      cells: [
        {
          column: 0,
          hitOwner: "3",
          row: 0,
          semanticOwner: "2",
          style: { attributes: ["bold"], background: "default", foreground: "cyan" },
          text: "界",
        },
      ],
      runs: [],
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
    expect(descriptor(value).content.cells[0]?.text).toBe("好");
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

  it("rejects links and cursors that the custom-surface contract cannot carry", () => {
    const linked = {
      ...frame("界"),
      links: [{ id: "1", uri: "https://example.test" }],
    };
    expect(
      createCellSurface({ alt: "linked", frame: linked, protocol: "demo.link" }),
    ).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });

    const cursor = {
      ...frame("界"),
      cursor: { column: 0, row: 0, shape: "bar" as const, visible: true },
    };
    expect(
      createCellSurface({ alt: "cursor", frame: cursor, protocol: "demo.cursor" }),
    ).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });

    const sourceOffsets = {
      ...frame("界"),
      spans: [{ ...at(frame("界").spans, 0), sourceEnd: 1, sourceStart: 0 }],
    };
    expect(
      createCellSurface({ alt: "source", frame: sourceOffsets, protocol: "demo.source" }),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }, ok: false });
  });

  it("retains a styled empty cell as a native cell batch entry", () => {
    const styledEmpty = {
      ...frame("界"),
      cells: [
        { kind: "head" as const, spanId: "1" },
        { headOffset: 1, kind: "continuation" as const, spanId: "1" },
        { kind: "empty" as const, linkId: null, styleId: "2" },
        { kind: "empty" as const, linkId: null, styleId: "1" },
      ],
      styles: [
        { attributes: ["bold" as const], background: "default", foreground: "cyan", id: "1" },
        { attributes: [], background: "red", foreground: "default", id: "2" },
      ],
    };
    const value = requiredSurface(
      createCellSurface({ alt: "empty", frame: styledEmpty, protocol: "demo.empty" }),
    );
    expect(descriptor(value).content.cells).toContainEqual({
      column: 2,
      row: 0,
      style: { attributes: [], background: "red", foreground: "default" },
      text: " ",
    });
  });
});
