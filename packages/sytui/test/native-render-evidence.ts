import { createComponentTestRenderer, type ComponentTestRendererOptions } from "@sytui/testing";

import type { SytuiRenderOutput } from "../src/facade-types.ts";
import type { SytuiCellFrame } from "../src/public-types.ts";

const DEFAULT_VIEWPORT = Object.freeze({ columns: 20, rows: 4 });

export function requireNativeFrameId(output: SytuiRenderOutput): string {
  if (!output.nativeOnly) throw new Error("expected a native-only render output");
  return output.nativeFrameId;
}

/** Render a public root's admitted native tree when a visual frame is needed. */
export function requireNativeFrame(
  output: SytuiRenderOutput,
  options: ComponentTestRendererOptions = {},
): SytuiCellFrame {
  if (!output.nativeOnly) throw new Error("expected a native-only render output");
  const nativeRoot = output.nativeRoot;
  if (nativeRoot === undefined) throw new Error("native-only render omitted its native root");
  const renderer = createComponentTestRenderer(nativeRoot, {
    ...options,
    actionPolicy: "allow-unmanaged",
    viewport: options.viewport ?? DEFAULT_VIEWPORT,
  });
  try {
    return renderer.frame;
  } finally {
    renderer.dispose();
  }
}
