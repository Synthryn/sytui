import { describe, expect, it } from "vitest";
import { createViewportElement, Overlay, Text, View } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";
import { createVisualInspector } from "../src/diagnostics-visual.ts";
import type { ReadOnlyVisualInspector } from "../src/diagnostics-visual-types.ts";

describe("component renderer overlay text capture", () => {
  it("occludes opaque modal backgrounds without changing transparent overlays", () => {
    const opaque = testRender(overlayScene({ background: "surface" }));
    const transparent = testRender(overlayScene({}));
    try {
      expect(opaque.screen.text).toBe("MODAL");
      expect(transparent.screen.text).toBe("MODAL-CONTENT");
    } finally {
      expect(opaque.dispose().ok).toBe(true);
      expect(transparent.dispose().ok).toBe(true);
    }
  });

  it("keeps transparent overlays transparent under an ordinary background parent", () => {
    const renderer = testRender(
      createViewportElement(
        () =>
          View({
            style: {
              layout: { height: { kind: "cells", value: 2 } },
              paint: { background: "surface" },
            },
            children: [
              Text({ text: "BOARD-CONTENT" }),
              Overlay({
                layer: "modal",
                style: {
                  layout: {
                    height: { kind: "cells", value: 1 },
                    width: { kind: "cells", value: 13 },
                  },
                },
                children: Text({ text: "MODAL" }),
              }),
            ],
          }),
        undefined,
        undefined,
        Text({ text: "fallback" }),
      ),
    );
    try {
      expect(renderer.screen.text).toBe("MODAL-CONTENT");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("keeps nested modal capture on the topmost opaque surface", () => {
    const renderer = testRender(
      View({
        children: [
          Text({ text: "BACKGROUND" }),
          Overlay({
            layer: "modal",
            style: {
              layout: { width: { kind: "cells", value: 10 } },
              paint: { background: "surface" },
            },
            children: [
              Text({ text: "OUTER" }),
              Overlay({
                layer: "modal",
                style: {
                  layout: { width: { kind: "cells", value: 10 } },
                  paint: { background: "surface" },
                },
                children: Text({ text: "INNER" }),
              }),
            ],
          }),
        ],
      }),
      { viewport: { columns: 32, rows: 4 } },
    );
    try {
      expect(renderer.screen.text).toBe("INNER");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("uses the same occlusion policy in the visual inspector text capture", () => {
    const renderer = testRender(overlayScene({ background: "surface" }));
    try {
      expect(requireVisualInspector(renderer.output).captureText()).toBe("MODAL");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

function overlayScene(paint: Readonly<{ readonly background?: string }>) {
  return createViewportElement(
    () =>
      View({
        style: { layout: { height: { kind: "cells", value: 2 } } },
        children: [
          Text({ text: "BOARD-CONTENT" }),
          Overlay({
            layer: "modal",
            style: {
              layout: {
                height: { kind: "cells", value: 1 },
                width: { kind: "cells", value: 13 },
              },
              ...(paint.background === undefined ? {} : { paint }),
            },
            children: Text({ text: "MODAL" }),
          }),
        ],
      }),
    undefined,
    undefined,
    Text({ text: "fallback" }),
  );
}

function requireVisualInspector(
  output: ReturnType<typeof testRender>["output"],
): ReadOnlyVisualInspector {
  const result = createVisualInspector(output);
  if (!result.ok) throw new Error("visual inspector creation failed");
  return result.value;
}
