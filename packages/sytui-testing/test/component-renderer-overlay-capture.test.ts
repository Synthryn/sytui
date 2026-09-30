import { describe, expect, it } from "vitest";
import { createViewportElement, Overlay, Text, View } from "@sytui/jsx";
import { Popover } from "@sytui/ui";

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
                layer: "popover",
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
            layer: "popover",
            style: {
              layout: { width: { kind: "cells", value: 10 } },
              paint: { background: "surface" },
            },
            children: [
              Text({ text: "OUTER" }),
              Overlay({
                layer: "popover",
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

  it("keeps opaque popover content visible in every capture", () => {
    const renderer = testRender(
      View({
        children: [
          Text({ text: "BACKGROUND" }),
          Popover({
            open: true,
            label: "commands",
            style: {
              layout: {
                height: { kind: "cells", value: 1 },
                width: { kind: "cells", value: 13 },
              },
            },
            children: Text({ text: "POPOVER" }),
          }),
        ],
      }),
      { viewport: { columns: 32, rows: 4 } },
    );
    try {
      const nativeFrameText = renderer.native.applied.nativeFrame?.spans
        .map((span) => span.text)
        .join("");
      expect(nativeFrameText).toBe("POPOVER");
      expect(nativeFrameText).not.toContain("BACKGROUND");
      expect(renderer.screen.text).toBe("POPOVER");
      const inspector = requireVisualInspector(renderer.output);
      expect(inspector.captureText()).toBe("POPOVER");
      const png = inspector.capturePng();
      expect(png).toMatchObject({
        ok: true,
        value: {
          artifactHash: "a434547763ca2f56e12d773f69769f86d03123419f7051c386f266dc7965a4fa",
          width: 256,
          height: 64,
          truncated: false,
        },
      });
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("keeps opaque popover capture stable at the 20-column viewport", async () => {
    const renderer = testRender(
      View({
        children: [
          Text({ text: "BACKGROUND" }),
          Popover({
            open: true,
            style: {
              layout: {
                height: { kind: "cells", value: 1 },
                width: { kind: "cells", value: 13 },
              },
            },
            children: Text({ text: "POPOVER" }),
          }),
        ],
      }),
      { viewport: { columns: 32, rows: 4 } },
    );
    try {
      await expect(renderer.user.resize({ columns: 20, rows: 16 })).resolves.toMatchObject({
        ok: true,
      });
      expect(renderer.frame.columns).toBe(20);
      expect(renderer.frame.rows).toBe(16);
      expect(renderer.screen.text).toBe("POPOVER");
      expect(requireVisualInspector(renderer.output).captureText()).toBe("POPOVER");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("does not inherit an ordinary parent's background into a transparent popover", () => {
    const renderer = testRender(
      View({
        style: { paint: { background: "surface" } },
        children: [
          Text({ text: "BOARD-CONTENT" }),
          Popover({
            open: true,
            transparent: true,
            style: {
              layout: {
                height: { kind: "cells", value: 1 },
                width: { kind: "cells", value: 13 },
              },
            },
            children: Text({ text: "POPOVER" }),
          }),
        ],
      }),
      { viewport: { columns: 32, rows: 4 } },
    );
    try {
      expect(renderer.screen.text).toBe("POPOVERONTENT");
      expect(requireVisualInspector(renderer.output).captureText()).toBe("POPOVERONTENT");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it.each([
    { name: "no background", className: undefined, background: undefined, underlayVisible: true },
    { name: "unrelated class", className: "bold", background: undefined, underlayVisible: true },
    {
      name: "transparent background",
      className: "bold",
      background: "transparent",
      underlayVisible: true,
    },
    {
      name: "inherited background",
      className: "bold",
      background: "inherit",
      underlayVisible: true,
    },
    {
      name: "default background utility",
      className: "bg-default",
      background: undefined,
      underlayVisible: false,
    },
    {
      name: "explicit default background",
      className: "bold",
      background: "default",
      underlayVisible: false,
    },
  ])("compiles $name overlay background without losing authoring intent", (control) => {
    const renderer = testRender(overlayBackgroundScene(control), {
      viewport: { columns: 20, rows: 2 },
    });
    try {
      const rowText = compiledNativeRowText(renderer, 0);
      expect(rowText.includes("YTUI_SENTINEL")).toBe(control.underlayVisible);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("keeps a transparent nested modal above its opaque modal ancestry", () => {
    const renderer = testRender(
      View({
        children: [
          Text({ text: "BACKGROUND" }),
          Overlay({
            layer: "popover",
            style: {
              layout: {
                height: { kind: "cells", value: 2 },
                width: { kind: "cells", value: 13 },
              },
              paint: { background: "surface" },
            },
            children: [
              Text({ text: "OUTER" }),
              Overlay({
                layer: "popover",
                style: {
                  layout: {
                    height: { kind: "cells", value: 1 },
                    width: { kind: "cells", value: 13 },
                  },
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
      expect(requireVisualInspector(renderer.output).captureText()).toBe("INNER");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("keeps a modal surface above a transparent nested popover", () => {
    const renderer = testRender(
      View({
        children: [
          Text({ text: "BACKGROUND" }),
          Overlay({
            layer: "modal",
            style: {
              layout: {
                direction: "row",
                height: { kind: "cells", value: 1 },
                width: { kind: "cells", value: 14 },
              },
              paint: { background: "surface" },
            },
            children: [
              View({
                style: {
                  layout: {
                    height: { kind: "cells", value: 1 },
                    width: { kind: "cells", value: 13 },
                  },
                },
                children: [
                  Text({ text: "MODAL" }),
                  Popover({
                    open: true,
                    transparent: true,
                    style: {
                      layout: {
                        height: { kind: "cells", value: 1 },
                        width: { kind: "cells", value: 13 },
                      },
                    },
                    children: Text({ text: "POPOVER" }),
                  }),
                ],
              }),
              View({
                stacking: "backdrop",
                style: {
                  layout: {
                    height: { kind: "cells", value: 1 },
                    width: { kind: "cells", value: 1 },
                  },
                },
              }),
            ],
          }),
        ],
      }),
      { viewport: { columns: 32, rows: 4 } },
    );
    try {
      expect(renderer.screen.text).toBe("MODAL");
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
            layer: "popover",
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

function overlayBackgroundScene(control: {
  readonly className: string | undefined;
  readonly background: string | undefined;
}) {
  return View({
    style: {
      layout: {
        height: { kind: "cells", value: 2 },
        width: { kind: "cells", value: 20 },
      },
      paint: { background: "surface" },
    },
    children: [
      Text({
        text: "SYTUI_SENTINEL",
        style: {
          layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 20 } },
        },
      }),
      Popover({
        open: true,
        transparent: true,
        placementColumn: 0,
        placementRow: 0,
        ...(control.className === undefined ? {} : { className: control.className }),
        style: {
          layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 2 } },
          ...(control.background === undefined
            ? {}
            : { paint: { background: control.background } }),
        },
        children: Text({ text: "O" }),
      }),
    ],
  });
}

function compiledNativeRowText(renderer: ReturnType<typeof testRender>, row: number): string {
  const frame = renderer.native.applied.nativeFrame;
  if (frame === undefined) return "";
  return frame.spans
    .filter((span) => span.row === row)
    .toSorted((left, right) => left.column - right.column)
    .map((span) => span.text)
    .join("");
}

function requireVisualInspector(
  output: ReturnType<typeof testRender>["output"],
): ReadOnlyVisualInspector {
  const result = createVisualInspector(output);
  if (!result.ok) throw new Error("visual inspector creation failed");
  return result.value;
}
