import { describe, expect, it, vi } from "vitest";

import {
  copyElementLifecycleMetadata,
  elementLifecycleMetadataFor,
  retainElementLifecycle,
  type UIElement,
} from "../../src/jsx/index.ts";
import { View } from "../../src/jsx/elements.ts";

describe("retained element lifecycle metadata", () => {
  it("stays out of props while surviving clones", () => {
    const onFocus = vi.fn<() => void>();
    const metadata = { onFocus };
    const source = retainElementLifecycle(
      View({ id: 7n, style: { interaction: { focusable: true } } }),
      metadata,
    );
    const clone = Object.freeze({
      ...source,
      props: Object.freeze({ ...source.props, label: "clone" }),
    });
    copyElementLifecycleMetadata(source, clone);

    expect(source.props).not.toHaveProperty("onFocus");
    expect(typeof elementLifecycleMetadataFor(clone)?.onFocus).toBe("function");
    elementLifecycleMetadataFor(clone)?.onFocus?.();
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it("makes disposed metadata unavailable to later clones", () => {
    const dispose = vi.fn<() => void>();
    const source = retainElementLifecycle(View({ id: 8n }), { dispose });
    const clone = cloneElement(source);
    copyElementLifecycleMetadata(source, clone);
    expect(typeof elementLifecycleMetadataFor(clone)?.dispose).toBe("function");

    const cleanup = elementLifecycleMetadataFor(source)?.dispose;
    cleanup?.();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(elementLifecycleMetadataFor(source)).toBeUndefined();
    expect(elementLifecycleMetadataFor(clone)).toBeUndefined();
  });
});

function cloneElement(element: UIElement): UIElement {
  return Object.freeze({ ...element, props: Object.freeze({ ...element.props }) });
}
