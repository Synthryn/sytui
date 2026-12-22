import { describe, expect, it, vi } from "vitest";
import {
  copyElementMetadata,
  createElement,
  createViewportElement,
  hasViewportElementFactory,
  resolveViewportElement,
} from "../../src/jsx/elements.ts";
import type { UIElement } from "../../src/jsx/types.ts";

describe("restyled element metadata", () => {
  it("keeps live viewport factories", () => {
    const factory = vi.fn<() => UIElement>(() => createElement("view", { id: 1n }));
    const source = createViewportElement(factory);
    const target = copyElementMetadata(source, createElement("fragment"));
    expect(hasViewportElementFactory(target)).toBe(true);
    expect(resolveViewportElement(target, { viewport: { columns: 80, rows: 24 } }).props.id).toBe(
      1n,
    );
    expect(factory).toHaveBeenCalledWith({ viewport: { columns: 80, rows: 24 } });
  });
});
