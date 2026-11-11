import { describe, expect, it, vi } from "vitest";
import {
  copyElementMetadata,
  createElement,
  createViewportElement,
  hasViewportElementFactory,
  resolveViewportElement,
} from "../../src/jsx/elements.ts";
import {
  inputControllerMetadataFor,
  retainInputController,
} from "../../src/jsx/input-controller.ts";
import {
  elementLifecycleMetadataFor,
  retainElementLifecycle,
} from "../../src/jsx/element-lifecycle.ts";
import type { UIElement } from "../../src/jsx/types.ts";

describe("restyled element metadata", () => {
  it("preserves controller identity and lifecycle ownership without serializing callbacks", () => {
    const controller = {};
    const onFocus = vi.fn<() => void>();
    const source = retainElementLifecycle(
      retainInputController(createElement("input"), controller, true),
      { onFocus },
    );
    const target = copyElementMetadata(source, createElement("input", { className: "fg-muted" }));
    expect(inputControllerMetadataFor(target)).toEqual({ controller, multiline: true });
    expect(inputControllerMetadataFor(target)?.controller).toBe(controller);
    elementLifecycleMetadataFor(target)?.onFocus?.();
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(target.props).toEqual({ className: "fg-muted" });
  });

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
