import { describe, expect, it } from "vitest";

import {
  GeometryFrames,
  type GeometryFrame,
  type GeometryFrameStep,
  type StoredPlacement,
} from "../../src/host/geometry-frames.ts";
import { PlacementItems } from "../../src/host/placement-items.ts";
import {
  commitOf,
  portFrame,
  storedPlacement,
  VIEWPORT as FULL_VIEWPORT,
} from "./stored-geometry-fixtures.ts";

const VIEWPORT: GeometryFrame = {
  parent: 0,
  opener: null,
  shiftColumns: 0,
  shiftRows: 0,
  clip: { column: 0, row: 0, width: 40, height: 20 },
  scrollOffset: { columns: 0, rows: 0 },
};

const port = (parent: number, top: number, rows: number, height = 10): GeometryFrame => ({
  parent,
  opener: "9",
  shiftColumns: 2,
  shiftRows: top - rows,
  clip: { column: 2, row: top, width: 30, height },
  scrollOffset: { columns: 0, rows },
});

const step = (
  frames: readonly (readonly [number, GeometryFrame])[],
  frameCount: number,
  more: Partial<GeometryFrameStep> = {},
): GeometryFrameStep => ({
  changed: new Map(frames),
  frameCount,
  units: { columns: 1, rows: 1 },
  cell: null,
  view: { inView: [], parts: new Map(), halfRows: new Map() },
  ...more,
});

function placed(frame: number, row: number, height = 1): StoredPlacement {
  const rect = { column: 1, row, width: 5, height };
  return {
    node: "1",
    generation: "1",
    owner: null,
    nativeNode: "1",
    nativeOwner: null,
    rect,
    contentRect: rect,
    localClip: "everywhere",
    scrollExtent: { width: 5, height },
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 0,
    frame,
    portFrame: 0,
    paintRank: 0,
  };
}

function after(frames: GeometryFrames, next: GeometryFrameStep): GeometryFrames {
  const result = frames.with(next);
  if (typeof result === "string") throw new Error(result);
  return result;
}

describe("geometry frames", () => {
  it("adds the shifts of nested ports and intersects their clips", () => {
    const first = after(
      GeometryFrames.NONE,
      step(
        [
          [0, VIEWPORT],
          [1, port(0, 3, 0)],
          [2, port(1, 8, 4, 6)],
        ],
        3,
      ),
    );
    // Local row 5 stands at 5 + (8 - 4) + 3, and both ports show it.
    expect(first.placement(placed(2, 5)).rect).toMatchObject({ column: 5, row: 12 });
    expect(first.isInView(placed(2, 5))).toBe(true);
    // The inner port shows rows 11 to 17, the outer one rows 3 to 13.
    expect(first.placement(placed(2, 6)).clippedRect).toBeNull();

    const scrolled = after(first, step([[1, port(0, 3, 4)]], 3));
    expect(scrolled.placement(placed(2, 6))).toMatchObject({
      rect: { row: 9 },
      clippedRect: { row: 9, height: 1 },
      visible: true,
    });
    // The first revision is not changed by the second.
    expect(first.placement(placed(2, 6)).rect.row).toBe(13);
  });

  it("rounds positions and not shifts, and keeps a sliver that rounds out of its clip", () => {
    const units = { columns: 640, rows: 1280 };
    const scaled = (scroll: number): GeometryFrame => ({
      ...VIEWPORT,
      shiftRows: -scroll,
      clip: { column: 0, row: 0, width: 25_600, height: 12_800 },
    });
    const viewport = { ...VIEWPORT, clip: { column: 0, row: 0, width: 25_600, height: 25_600 } };
    const at = (scroll: number, row: number, height: number) =>
      after(
        GeometryFrames.NONE,
        step(
          [
            [0, viewport],
            [1, scaled(scroll)],
          ],
          2,
          { units, cell: { width: 10, height: 20 } },
        ),
      ).placement(placed(1, row, height));
    // 30 to 50 pixels are rows 2 to 3; ten pixels further up they are rows 1 to 2.
    expect(at(0, 1920, 1280).rect).toMatchObject({ row: 2, height: 1 });
    expect(at(640, 1920, 1280).rect).toMatchObject({ row: 1, height: 1 });
    expect(at(0, 1920, 1280).pixelBox).toMatchObject({ top: -10, height: 20 });
    // Its last three pixels show above row 10, where the box itself rounds to row 10.
    expect(at(0, 12_608, 1280)).toMatchObject({
      rect: { row: 10 },
      clippedRect: { row: 9, height: 1 },
    });
  });

  it("shows and clicks text that stands below its box", () => {
    const list = storedPlacement(3, 0, {
      rect: { column: 0, row: 0, width: 9, height: 2 },
      portFrame: 1,
    });
    const clickedAfter = (scrolled: number, width: number, height: number) => {
      const contentRect = { column: 0, row: 0, width, height };
      const text = storedPlacement(2, 0, { frame: 1, contentRect });
      const frames = [FULL_VIEWPORT, portFrame(list, scrolled)];
      const { places } = commitOf(PlacementItems.of([list, text]), frames);
      return places.boxOf({ placement: text.nativeNode, owner: null });
    };
    // The box is one row high and scrolled away; the last of its three lines shows.
    expect(clickedAfter(2, 9, 3)).toMatchObject({
      rect: { row: -2, width: 9, height: 3 },
      clipRect: { row: 0, height: 1 },
      visible: true,
    });
    expect(clickedAfter(2, 0, 3).visible).toBe(false);
    expect(clickedAfter(0, 12, 0).rect).toMatchObject({ width: 9, height: 1 });
  });

  it("refuses frames that do not lead to the viewport", () => {
    const first = step(
      [
        [0, VIEWPORT],
        [1, port(0, 0, 0)],
        [2, port(1, 0, 0)],
      ],
      3,
    );
    const frames = after(GeometryFrames.NONE, first);
    expect(frames.with(step([[1, port(2, 0, 0)]], 3))).toBe("hold a frame that stands in itself");
    expect(frames.with(step([[2, port(7, 0, 0)]], 3))).toBe("name an unknown parent frame");
    expect(frames.with(step([], 4))).toBe("leave out a frame");
    // A moved box stands after the frames of the boxes inside it.
    const moved = step(
      [
        [1, port(3, 0, 0)],
        [3, port(0, 5, 0)],
      ],
      4,
    );
    expect(after(frames, moved).placement(placed(1, 0)).rect.row).toBe(5);
  });
});
