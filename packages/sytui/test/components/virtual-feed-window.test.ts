import { describe, expect, it } from "vitest";
import {
  edgeWindow,
  planWindow,
  reconcileWindow,
  windowAround,
} from "../../src/components/virtual-feed/window.ts";

const list = (count: number, from = 0): number[] =>
  Array.from({ length: count }, (_, index) => from + index);
const key = (item: number): number => item;

describe("feed window", () => {
  it("keeps the same items when a page is prepended", () => {
    const before = windowAround(list(100, 1000), key, 50, 20);
    const after = reconcileWindow(before, [...list(30, 970), ...list(100, 1000)], key);
    expect([after.start, after.end, after.anchorKey]).toEqual([
      before.start + 30,
      before.end + 30,
      before.anchorKey,
    ]);
  });

  it("extends a window that reached the tail and leaves one that did not", () => {
    const atTail = edgeWindow(list(100), key, 20, "tail");
    expect(reconcileWindow(atTail, list(103), key)).toMatchObject({ start: 80, end: 103 });
    const inside = windowAround(list(100), key, 40, 20);
    expect(reconcileWindow(inside, list(103), key)).toMatchObject({ start: 30, end: 50 });
  });

  it("returns the window itself when nothing changed, and clamps when the anchor is gone", () => {
    const window = windowAround(list(100), key, 50, 20);
    expect(reconcileWindow(window, list(100), key)).toBe(window);
    expect(reconcileWindow(window, list(10), key).end).toBe(10);
  });

  it("grows toward an edge nearer than the margin and trims one farther than twice it", () => {
    const window = windowAround(list(1000), key, 500, 20);
    const measure = { viewport: 10, offset: 0, extent: 20, heights: Array(20).fill(1) };
    const grown = planWindow(window, 1000, measure, 10, 1);
    expect(grown?.start).toBeLessThan(window.start);
    const far = { viewport: 10, offset: 40, extent: 60, heights: Array(60).fill(1) };
    const trimmed = planWindow({ ...window, end: window.start + 60 }, 1000, far, 10, 1);
    expect(trimmed?.start).toBeGreaterThan(window.start);
    expect(planWindow(window, 1000, { ...measure, offset: 5, extent: 25 }, 5, 1)).toBeNull();
  });
});
