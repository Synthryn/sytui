import { describe, expect, it } from "vitest";

import { shiftPlacement } from "../../src/host/geometry-translation.ts";
import type {
  NativeGeometryPlacement,
  NativeGeometryRect,
} from "../../src/host/native-geometry-model.ts";

const rect = (column: number, row: number, width = 6, height = 2): NativeGeometryRect =>
  Object.freeze({ column, row, width, height });

const target = Object.freeze({ node: "9", generation: "1", nativeNode: "90" });

function placementOf(
  optional: Partial<NativeGeometryPlacement>,
  boxes: Pick<NativeGeometryPlacement, "rect" | "contentRect" | "clippedRect">,
): NativeGeometryPlacement {
  return Object.freeze({
    node: "4",
    generation: "2",
    owner: "1",
    nativeNode: "40",
    nativeOwner: "10",
    scrollExtent: Object.freeze({ width: 6, height: 40 }),
    scrollOffset: Object.freeze({ columns: 0, rows: 3 }),
    visible: true,
    isOverlay: false,
    zIndex: 5,
    sourceOrder: 7,
    ...boxes,
    ...optional,
  });
}

const moved = (
  placement: NativeGeometryPlacement,
  boxes: Pick<NativeGeometryPlacement, "rect" | "contentRect" | "clippedRect">,
): NativeGeometryPlacement => ({ ...placement, ...boxes });

describe("shiftPlacement", () => {
  it("moves the three boxes and keeps every other field, present optional ones included", () => {
    const outer = rect(2, 10);
    const inner = rect(3, 11, 4, 1);
    const clip = rect(2, 10, 6, 1);
    const full = placementOf(
      {
        backdrop: true,
        modalScope: target,
        visibleChildAnchor: Object.freeze({ child: target, intraChildRow: 1, viewportRow: 0 }),
        scrollMargin: Object.freeze({ top: 1, right: 0, bottom: -1, left: 0 }),
        scrollPadding: Object.freeze({ top: 2, right: 0, bottom: 0, left: 0 }),
        scrollLocked: Object.freeze({ columns: false, rows: true }),
        pixelBox: Object.freeze({
          left: 2,
          top: -3,
          width: 58,
          height: 47,
          cellWidth: 10,
          cellHeight: 22,
        }),
      },
      { rect: outer, contentRect: inner, clippedRect: clip },
    );
    expect(shiftPlacement(full, -1, -4)).toStrictEqual(
      moved(full, {
        rect: rect(1, 6),
        contentRect: rect(2, 7, 4, 1),
        clippedRect: rect(1, 6, 6, 1),
      }),
    );
  });

  it("adds no key the placement did not have", () => {
    const bare = placementOf({}, { rect: rect(0, 4), contentRect: rect(0, 4), clippedRect: null });
    const result = shiftPlacement(bare, 0, 3);
    expect(Object.keys(result).toSorted()).toStrictEqual(Object.keys(bare).toSorted());
    expect(result.clippedRect).toBeNull();
  });

  it("keeps an explicit null modal scope and anchor as they were", () => {
    const nulled = placementOf(
      { modalScope: null, visibleChildAnchor: null },
      { rect: rect(0, 0), contentRect: rect(0, 0), clippedRect: null },
    );
    const result = shiftPlacement(nulled, 1, 1);
    expect(result.modalScope).toBeNull();
    expect(result.visibleChildAnchor).toBeNull();
  });

  it("serves one moved rectangle to every box that equals another, and freezes the result", () => {
    const leaf = placementOf(
      {},
      { rect: rect(0, 8), contentRect: rect(0, 8), clippedRect: rect(0, 8) },
    );
    const result = shiftPlacement(leaf, 0, -2);
    expect(result.contentRect).toBe(result.rect);
    expect(result.clippedRect).toBe(result.rect);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.rect)).toBe(true);
    expect(leaf.rect.row).toBe(8);
  });
});
