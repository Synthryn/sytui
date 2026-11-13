import { describe, expect, it } from "vitest";
import { thumbOf } from "../src/scroll.tsx";

describe("scroll thumb", () => {
  it("is absent when the content fits", () => {
    expect(thumbOf({ offset: 0, extent: 40, viewport: 40 })).toBeNull();
    expect(thumbOf({ offset: 0, extent: 12, viewport: 40 })).toBeNull();
    expect(thumbOf({ offset: 0, extent: 100, viewport: 0 })).toBeNull();
  });

  it("covers the visible share of the content and starts at the top", () => {
    expect(thumbOf({ offset: 0, extent: 160, viewport: 40 })).toEqual({ top: 0, size: 10 });
  });

  it("reaches the last row exactly when the content is scrolled to its end", () => {
    const thumb = thumbOf({ offset: 120, extent: 160, viewport: 40 });
    expect(thumb).toEqual({ top: 30, size: 10 });
  });

  it("sits halfway when half the hidden rows are above", () => {
    expect(thumbOf({ offset: 60, extent: 160, viewport: 40 })).toEqual({ top: 15, size: 10 });
  });

  it("keeps one row for very long content", () => {
    expect(thumbOf({ offset: 0, extent: 100_000, viewport: 40 })).toEqual({ top: 0, size: 1 });
    expect(thumbOf({ offset: 99_960, extent: 100_000, viewport: 40 })).toEqual({
      top: 39,
      size: 1,
    });
  });

  it("stays inside the track for an offset outside the content", () => {
    expect(thumbOf({ offset: 500, extent: 160, viewport: 40 })).toEqual({ top: 30, size: 10 });
    expect(thumbOf({ offset: -5, extent: 160, viewport: 40 })).toEqual({ top: 0, size: 10 });
  });
});
