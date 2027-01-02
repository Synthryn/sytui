import { describe, expect, it } from "vitest";

import { OPEN_SIZE, OPEN_START } from "../../src/host/geometry-frames.ts";
import { shiftStored } from "../../src/host/geometry-translation.ts";
import { storedPlacement } from "./stored-geometry-fixtures.ts";

const rect = (column: number, row: number, width = 6, height = 2) =>
  Object.freeze({ column, row, width, height });

const target = Object.freeze({ node: "9", generation: "1", nativeNode: "90" });

describe("shiftStored", () => {
  it("moves both boxes and the clip and keeps every other field, present optional ones included", () => {
    const full = storedPlacement(4, 0, {
      rect: rect(2, 10),
      contentRect: rect(3, 11, 4, 1),
      localClip: rect(2, 10, 6, 1),
      backdrop: true,
      modalScope: target,
      scrollMargin: Object.freeze({ top: 1, right: 0, bottom: -1, left: 0 }),
      scrollPadding: Object.freeze({ top: 2, right: 0, bottom: 0, left: 0 }),
      scrollLocked: Object.freeze({ columns: false, rows: true }),
      frame: 3,
      portFrame: 5,
    });
    expect(shiftStored(full, -1, -4)).toStrictEqual({
      ...full,
      rect: rect(1, 6),
      contentRect: rect(2, 7, 4, 1),
      localClip: rect(1, 6, 6, 1),
    });
  });

  it("leaves an axis open that is not clipped", () => {
    const sideways = rect(OPEN_START, 4, OPEN_SIZE, 3);
    const upwards = rect(4, OPEN_START, 3, OPEN_SIZE);
    const clipOf = (localClip: typeof sideways | "everywhere" | null) =>
      shiftStored(storedPlacement(1, 0, { localClip }), 2, 5).localClip;
    expect(clipOf(sideways)).toEqual(rect(OPEN_START, 9, OPEN_SIZE, 3));
    expect(clipOf(upwards)).toEqual(rect(6, OPEN_START, 3, OPEN_SIZE));
    expect(clipOf("everywhere")).toBe("everywhere");
    expect(clipOf(null)).toBeNull();
  });

  it("serves one moved rectangle to both boxes of a leaf, and freezes the result", () => {
    const leaf = storedPlacement(1, 8);
    const result = shiftStored(leaf, 0, -2);
    expect(result.contentRect).toBe(result.rect);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.rect)).toBe(true);
    expect(leaf.rect.row).toBe(8);
  });
});
