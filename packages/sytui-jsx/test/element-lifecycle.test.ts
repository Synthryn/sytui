import { describe, expect, it, vi } from "vitest";

import {
  copyElementLifecycleMetadata,
  elementLifecycleMetadataFor,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
  retainElementLifecycle,
  type SemanticProjection,
  type UIElement,
} from "../src/index.ts";
import { View } from "../src/elements.ts";

describe("retained element lifecycle metadata", () => {
  it("stays out of props while surviving clones and semantic/native projection", () => {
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
    expect(elementLifecycleMetadataFor(clone)).toBeDefined();
    elementLifecycleMetadataFor(clone)?.onFocus?.();
    expect(onFocus).toHaveBeenCalledTimes(1);

    const projected = lowerSemanticTreeWithMetadata(clone, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    const projection = requireProjection(projected);
    expect(projection.lifecycleMetadata.get("7")).toBeDefined();

    const native = projectNativeTree(clone);
    expect(elementLifecycleMetadataFor(native)).toBeDefined();
  });

  it("makes disposed metadata unavailable to later clones", () => {
    const dispose = vi.fn<() => void>();
    const source = retainElementLifecycle(View({ id: 8n }), { dispose });
    const clone = cloneElement(source);
    copyElementLifecycleMetadata(source, clone);
    expect(elementLifecycleMetadataFor(clone)).toBeDefined();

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

function requireProjection(
  result: ReturnType<typeof lowerSemanticTreeWithMetadata>,
): SemanticProjection {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
