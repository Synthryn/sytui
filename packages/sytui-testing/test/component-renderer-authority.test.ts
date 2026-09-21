import { describe, expect, it } from "vitest";
import { type NativeFrameSnapshot } from "@sytui/host-node";
import { createViewportElement, Overlay, Portal, Text, View } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";
import {
  NativeComponentRenderer,
  projectNativeComponentRender,
} from "../src/component-renderer-native.ts";
import {
  prepareComponentRender,
  type PreparedComponentRender,
} from "../src/component-renderer-commit.ts";
import { hashJson } from "../src/diagnostics-shared.ts";
import { outputFor } from "../src/component-renderer-helpers.ts";
import { createRenderDiagnostic } from "../src/diagnostics-render.ts";
import { captureFrameText as captureCellFrameText } from "../src/component-renderer-screen.ts";

describe("component renderer authority", () => {
  it("passes one viewport-resolved tree to native and public output", () => {
    const element = createViewportElement(
      ({ viewport }) => Text({ text: viewportText(viewport.columns) }),
      undefined,
      undefined,
      Text({ text: "fallback" }),
    );
    const renderer = testRender(element, { viewport: { columns: 80, rows: 4 } });
    const output = nativeOutputText(renderer.native.output);

    expect(renderer.screen.text).toBe("wide");
    expect(output).toContain("wide");
    expect(output).not.toContain("fallback");
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).toContain("wide");
    expect(renderer.frame.frameId).toBe(renderer.native.applied.nativeFrame?.frameHash);
    expect(renderer.cellFrame.frameId).toBe(renderer.frame.frameId);
    expect(renderer.frame).toBe(renderer.cellFrame);
    expect(renderer.output.frame).toBe(renderer.frame);
    expect(renderer.output.cellFrame).toBe(renderer.cellFrame);
    expect(renderer.output.rendered.frame).toBe(renderer.frame);
    expect(renderer.frame.frameHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("publishes native frame and geometry evidence through visual diagnostics", () => {
    const renderer = testRender(
      View({
        children: Text({ text: "native diagnostics" }),
        style: {
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: 18 },
          },
        },
      }),
      { viewport: { columns: 24, rows: 2 } },
    );
    try {
      const { geometry, nativeFrame } = nativeVisualEvidence(renderer);
      expect(renderer.frame.frameId).toBe(nativeFrame.frameHash);
      expect(renderer.frame).toBe(renderer.cellFrame);
      expect(renderer.output.frame).toBe(renderer.frame);
      expect(renderer.output.cellFrame).toBe(renderer.cellFrame);
      expect(renderer.output.rendered.frame).toBe(renderer.frame);
      expect(renderer.frame.spans.map(publicSpanShape)).toEqual(
        nativeFrame.spans.map(nativeSpanShape),
      );
      expect(renderer.output.rendered.layout.placements).toEqual(
        geometry.placements.map(publicPlacementShape),
      );
      const diagnostic = createRenderDiagnostic(renderer.output);
      expect(diagnostic.revisions.frameId).toBe(nativeFrame.frameHash);
      expect(diagnostic.viewport).toEqual({ columns: 24, rows: 2 });
      expect(diagnostic.layout.placementCount).toBe(geometry.placements.length);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("uses native content for visual text queries instead of semantic-only text", () => {
    const renderer = testRender(
      View({
        children: Text({ text: "visible text" }),
        semantics: { name: "semantic-only name", role: "status" },
      }),
    );

    expect(renderer.screen.queryByText("semantic-only name")).toBeNull();
    expect(renderer.screen.queryByText("visible text")).toMatchObject({
      nodeId: null,
      text: "visible text",
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("applies the selected Unicode profile to native frame widths", () => {
    const renderer = testRender(
      View({
        children: Text({ text: "·" }),
        style: {
          layout: {
            width: { kind: "cells", value: 8 },
            height: { kind: "cells", value: 1 },
          },
        },
      }),
      {
        unicodeProfile: "sytui-unicode-17-cjk-wide-v1",
        viewport: { columns: 8, rows: 1 },
      },
    );
    try {
      const span = renderer.native.applied.nativeFrame?.spans.find(
        (candidate) => candidate.text === "·",
      );
      expect(span?.width).toBe(2);
      expect(renderer.frame.unicodeProfileHash).toBe(
        "32bc84e3c54a0541a03eb05769af803f4c2dd17a037fb062341da903aed4793f",
      );
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("publishes native portal, overlay, and narrow-viewport geometry", async () => {
    const element = createViewportElement(
      ({ viewport }) =>
        View({
          style: {
            layout: {
              height: { kind: "cells", value: 4 },
              width: { kind: "cells", value: 60 },
            },
          },
          children: [
            Text({
              text: viewportTextForNative(viewport.columns),
              style: {
                layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 8 } },
              },
            }),
            Portal({
              target: "main",
              style: {
                layout: {
                  height: { kind: "cells", value: 1 },
                  width: { kind: "cells", value: 14 },
                },
              },
              children: Text({
                text: "portal content",
                style: {
                  layout: {
                    height: { kind: "cells", value: 1 },
                    width: { kind: "cells", value: 14 },
                  },
                },
              }),
            }),
            Overlay({
              layer: "popover",
              style: {
                layout: {
                  height: { kind: "cells", value: 1 },
                  width: { kind: "cells", value: 15 },
                },
              },
              children: Text({
                text: "overlay content",
                style: {
                  layout: {
                    height: { kind: "cells", value: 1 },
                    width: { kind: "cells", value: 15 },
                  },
                },
              }),
            }),
          ],
        }),
      undefined,
      undefined,
      Text({ text: "fallback" }),
    );
    const renderer = testRender(element, { viewport: { columns: 80, rows: 4 } });

    expect(renderer.screen.text).not.toContain("wide");
    expect(renderer.screen.text).toContain("portal content");
    expect(renderer.screen.text).toContain("overlay content");
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).not.toContain("wide");
    const wide = nativeVisualEvidence(renderer);
    expect(wide.geometry.witness).toMatchObject({ columns: 80, rows: 4 });
    expect(renderer.output.rendered.layout.placements).toEqual(
      wide.geometry.placements.map(publicPlacementShape),
    );
    expect(wide.geometry.placements.map(placementSummary)).toEqual([
      { isOverlay: false, sourceOrder: 0, width: 80, x: 0, y: 0, zIndex: 0 },
      { isOverlay: false, sourceOrder: 1, width: 60, x: 0, y: 0, zIndex: 0 },
      { isOverlay: false, sourceOrder: 2, width: 8, x: 0, y: 0, zIndex: 0 },
      { isOverlay: false, sourceOrder: 3, width: 14, x: 0, y: 1, zIndex: 0 },
      { isOverlay: false, sourceOrder: 4, width: 14, x: 0, y: 1, zIndex: 0 },
      { isOverlay: true, sourceOrder: 7, width: 15, x: 0, y: 0, zIndex: 1 },
      { isOverlay: true, sourceOrder: 8, width: 15, x: 0, y: 0, zIndex: 1 },
    ]);
    expect(nativePlacementForKind(renderer, wide.geometry, "Portal")).toMatchObject({
      isOverlay: false,
      sourceOrder: 3,
    });
    expect(nativePlacementForKind(renderer, wide.geometry, "Overlay")).toMatchObject({
      isOverlay: true,
      rect: { column: 0, row: 0, width: 15, height: 1 },
      sourceOrder: 7,
      zIndex: 1,
    });

    await expect(renderer.user.resize({ columns: 20, rows: 3 })).resolves.toMatchObject({
      ok: true,
    });
    expect(renderer.screen.text).not.toContain("narrow");
    expect(renderer.native.applied).toMatchObject({ columns: 20, rows: 3 });
    expect(renderer.native.applied.nativeFrame).toMatchObject({ columns: 20, rows: 3 });
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).not.toContain("narrow");
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).toContain("portal content");
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).toContain("overlay content");
    const narrow = nativeVisualEvidence(renderer);
    expect(narrow.geometry.witness).toMatchObject({ columns: 20, rows: 3 });
    expect(narrow.geometry.geometryHash).not.toBe(wide.geometry.geometryHash);
    expect(renderer.output.rendered.layout.placements).toEqual(
      narrow.geometry.placements.map(publicPlacementShape),
    );
    expect(narrow.geometry.placements.map(placementSummary)).toEqual([
      { isOverlay: false, sourceOrder: 0, width: 20, x: 0, y: 0, zIndex: 0 },
      { isOverlay: false, sourceOrder: 1, width: 60, x: 0, y: 0, zIndex: 0 },
      { isOverlay: false, sourceOrder: 2, width: 8, x: 0, y: 0, zIndex: 0 },
      { isOverlay: false, sourceOrder: 3, width: 14, x: 0, y: 1, zIndex: 0 },
      { isOverlay: false, sourceOrder: 4, width: 14, x: 0, y: 1, zIndex: 0 },
      { isOverlay: true, sourceOrder: 7, width: 15, x: 0, y: 0, zIndex: 1 },
      { isOverlay: true, sourceOrder: 8, width: 15, x: 0, y: 0, zIndex: 1 },
    ]);
    expect(nativePlacementForKind(renderer, narrow.geometry, "Portal")).toMatchObject({
      isOverlay: false,
      rect: { column: 0, row: 1, width: 14, height: 1 },
      sourceOrder: 3,
    });
    expect(nativePlacementForKind(renderer, narrow.geometry, "Overlay")).toMatchObject({
      isOverlay: true,
      rect: { column: 0, row: 0, width: 15, height: 1 },
      sourceOrder: 7,
      zIndex: 1,
    });
    expect(renderer.dispose().ok).toBe(true);
  });

  it("projects deliberately divergent native text and geometry into public output", () => {
    const viewport = { columns: 24, rows: 2 };
    const sourceElement = View({
      children: Text({ text: "typescript source" }),
      style: {
        layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 17 } },
      },
    });
    const sourceRenderer = testRender(sourceElement, { viewport });
    const prepared = prepareComponentRender({
      baseRevision: null,
      element: sourceElement,
      focusedNodeId: null,
      inputSelection: undefined,
      revision: 1n,
      sessionGeneration: 1n,
      styleEnvironment: undefined,
      styleState: undefined,
      theme: undefined,
      themeProfileHash: undefined,
      unicodeProfile: undefined,
      viewport,
    });
    const { artifacts, semantic } = requirePreparedRender(prepared);
    const sourceNativeEvidence = sourceRenderer.output.rendered;
    const native = new NativeComponentRenderer(1n);
    try {
      const divergent = View({
        children: Text({ text: "native source" }),
        style: {
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: 8 },
          },
        },
      });
      const commit = native.commit({
        artifacts,
        element: semantic.element,
        nativeRoot: divergent,
        scene: semantic.scene,
        styleEnvironment: semantic.styleEnvironment,
        syntheticNodeIds: semantic.syntheticNodeIds,
        targetIdentities: semantic.targetIdentities,
        theme: semantic.theme,
        themeProfileHash: semantic.themeProfileHash,
        unicodeProfile: semantic.unicodeProfile,
        viewport,
      });
      const projected = projectNativeComponentRender(semantic, artifacts, commit);
      const repeated = projectNativeComponentRender(semantic, artifacts, commit);
      const output = outputFor(projected.rendered, [], null, commit);
      const { geometry, nativeFrame } = nativeVisualEvidenceFromCommit(commit);

      expect(repeated.rendered.cellFrame).toBe(projected.rendered.cellFrame);
      expect(captureCellFrameText(projected.rendered.cellFrame)).toBe("native s");
      expect(captureCellFrameText(projected.rendered.cellFrame)).not.toContain("typescript");
      expect(output.frame).toBe(output.cellFrame);
      expect(output.rendered.frame).toBe(output.frame);
      expect(output.frame).toBe(projected.rendered.cellFrame);
      expect(output.frame.frameId).toBe(nativeFrame.frameHash);
      expect(output.frame.frameHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(output.frame.columns).toBe(24);
      expect(output.frame.rows).toBe(2);
      expect(output.rendered.layout.placements).toEqual(
        geometry.placements.map(publicPlacementShape),
      );
      expect(geometry.placements.map(placementSummary)).toEqual([
        { isOverlay: false, sourceOrder: 0, width: 24, x: 0, y: 0, zIndex: 0 },
        { isOverlay: false, sourceOrder: 1, width: 8, x: 0, y: 0, zIndex: 0 },
        { isOverlay: false, sourceOrder: 2, width: 8, x: 0, y: 0, zIndex: 0 },
      ]);
      expect(
        sourceNativeEvidence.layout.placements.map((placement) => placement.rect.width),
      ).toEqual([24, 17, 17]);

      const diagnostic = createRenderDiagnostic(output);
      expect(diagnostic.revisions).toEqual({
        accessibilityRevision: output.accessibility.revision,
        frameId: nativeFrame.frameHash,
        frameRevision: output.frame.sceneRevision,
        sceneRevision: output.scene.revision,
        semanticRevision: output.semantic.revision,
        sessionGeneration: output.scene.sessionGeneration,
      });
      expect(diagnostic.hashes.frame).toBe(output.frame.frameHash);
      expect(diagnostic.hashes).toEqual({
        accessibility: hashJson(diagnostic.accessibility),
        frame: output.frame.frameHash,
        interaction: hashJson(diagnostic.interaction),
        layout: hashJson(diagnostic.layout),
        scene: hashJson({
          nodeCount: output.scene.nodes.length,
          revision: output.scene.revision,
          rootCount: output.scene.roots.length,
          sessionGeneration: output.scene.sessionGeneration,
          surfaceCount: output.scene.surfaces.length,
        }),
        semantic: hashJson(diagnostic.semantic),
        style: hashJson(diagnostic.style),
      });
      expect(diagnostic.layout).toEqual({
        activeConditionCount: 0,
        clippedCount: geometry.placements.filter((placement) => placement.clippedRect !== null)
          .length,
        diagnosticCounts: { LAYOUT_CLAMPED: 0, LAYOUT_PERCENTAGE_AUTO: 0 },
        maxColumn: 24,
        maxRow: 2,
        overlayCount: geometry.placements.filter((placement) => placement.isOverlay).length,
        placementCount: geometry.placements.length,
        visibleCount: geometry.placements.filter((placement) => placement.visible).length,
      });
    } finally {
      expect(sourceRenderer.dispose().ok).toBe(true);
      native.dispose();
    }
  });
});

function requirePreparedRender(
  result: ReturnType<typeof prepareComponentRender>,
): PreparedComponentRender {
  if (!result.ok) throw new Error("source semantic render preparation failed");
  return result.value;
}

function nativeVisualEvidence(renderer: ReturnType<typeof testRender>): Readonly<{
  readonly geometry: NonNullable<ReturnType<typeof testRender>["native"]["geometry"]>;
  readonly nativeFrame: NonNullable<
    ReturnType<typeof testRender>["native"]["applied"]["nativeFrame"]
  >;
}> {
  const nativeFrame = renderer.native.applied.nativeFrame;
  const geometry = renderer.native.applied.geometry;
  if (nativeFrame === undefined || geometry === undefined) {
    throw new Error("native visual evidence is missing");
  }
  return { geometry, nativeFrame };
}

function nativeVisualEvidenceFromCommit(
  commit: Readonly<{
    readonly applied: Readonly<{
      readonly geometry?: NonNullable<ReturnType<typeof testRender>["native"]["geometry"]>;
      readonly nativeFrame?: NativeFrameSnapshot;
    }>;
  }>,
): Readonly<{
  readonly geometry: NonNullable<ReturnType<typeof testRender>["native"]["geometry"]>;
  readonly nativeFrame: NativeFrameSnapshot;
}> {
  const nativeFrame = commit.applied.nativeFrame;
  const geometry = commit.applied.geometry;
  if (nativeFrame === undefined || geometry === undefined) {
    throw new Error("native visual evidence is missing");
  }
  return { geometry, nativeFrame };
}

function nativePlacementForKind(
  renderer: ReturnType<typeof testRender>,
  geometry: NonNullable<ReturnType<typeof testRender>["native"]["geometry"]>,
  kind: "Overlay" | "Portal",
): NonNullable<ReturnType<typeof testRender>["native"]["geometry"]>["placements"][number] {
  const nodeId = renderer.scene.nodes.find((node) => node.kind === kind)?.id;
  if (nodeId === undefined) throw new Error(`native ${kind} fixture node is missing`);
  const placement = geometry.placements.find((candidate) => candidate.node === nodeId);
  if (placement === undefined) throw new Error(`native ${kind} fixture placement is missing`);
  return placement;
}

function placementSummary(
  placement: NonNullable<ReturnType<typeof testRender>["native"]["geometry"]>["placements"][number],
): Readonly<{
  readonly isOverlay: boolean;
  readonly sourceOrder: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
  readonly zIndex: number;
}> {
  return {
    isOverlay: placement.isOverlay,
    sourceOrder: placement.sourceOrder,
    width: placement.rect.width,
    x: placement.rect.column,
    y: placement.rect.row,
    zIndex: placement.zIndex,
  };
}

function publicPlacementShape(
  placement: NonNullable<ReturnType<typeof testRender>["native"]["geometry"]>["placements"][number],
): Readonly<{
  readonly clippedRect: null | Readonly<{
    readonly height: number;
    readonly width: number;
    readonly x: number;
    readonly y: number;
  }>;
  readonly contentRect: Readonly<{
    readonly height: number;
    readonly width: number;
    readonly x: number;
    readonly y: number;
  }>;
  readonly id: string;
  readonly isOverlay: boolean;
  readonly ownerId: string | null;
  readonly rect: Readonly<{
    readonly height: number;
    readonly width: number;
    readonly x: number;
    readonly y: number;
  }>;
  readonly sourceOrder: number;
  readonly visible: boolean;
  readonly zIndex: number;
}> {
  return {
    clippedRect:
      placement.clippedRect === null
        ? null
        : {
            height: placement.clippedRect.height,
            width: placement.clippedRect.width,
            x: placement.clippedRect.column,
            y: placement.clippedRect.row,
          },
    contentRect: {
      height: placement.contentRect.height,
      width: placement.contentRect.width,
      x: placement.contentRect.column,
      y: placement.contentRect.row,
    },
    id: placement.node,
    isOverlay: placement.isOverlay,
    ownerId: placement.owner,
    rect: {
      height: placement.rect.height,
      width: placement.rect.width,
      x: placement.rect.column,
      y: placement.rect.row,
    },
    sourceOrder: placement.sourceOrder,
    visible: placement.visible,
    zIndex: placement.zIndex,
  };
}

function viewportTextForNative(columns: number): string {
  return columns < 40 ? "narrow" : "wide";
}

function viewportText(columns: number): string {
  return columns >= 40 ? "wide" : "narrow";
}

function nativeOutputText(output: Uint8Array): string {
  const text = new TextDecoder().decode(output);
  let plain = "";
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      index = skipEscape(text, index + 1);
      continue;
    }
    const code = text.charCodeAt(index);
    if (code >= 0x20 && code !== 0x7f) plain += text[index];
    index += 1;
  }
  return plain;
}

function nativeFrameText(frame: NativeFrameSnapshot | undefined): string {
  return frame?.spans.map((span) => span.text).join("") ?? "";
}

function nativeSpanShape(span: NativeFrameSnapshot["spans"][number]): Readonly<{
  readonly column: number;
  readonly id: string;
  readonly row: number;
  readonly styleId: string;
  readonly text: string;
  readonly width: number;
}> {
  return {
    column: span.column,
    id: span.id,
    row: span.row,
    styleId: span.styleId,
    text: span.text,
    width: span.width,
  };
}

function publicSpanShape(span: {
  readonly id: string;
  readonly row: number;
  readonly startColumn: number;
  readonly styleId: string;
  readonly text: string;
  readonly width: number;
}): Readonly<{
  readonly column: number;
  readonly id: string;
  readonly row: number;
  readonly styleId: string;
  readonly text: string;
  readonly width: number;
}> {
  return {
    column: span.startColumn,
    id: span.id,
    row: span.row,
    styleId: span.styleId,
    text: span.text,
    width: span.width,
  };
}

function skipEscape(text: string, start: number): number {
  if (text[start] === "[") {
    let index = start + 1;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      index += 1;
      if (code >= 0x40 && code <= 0x7e) return index;
    }
    return index;
  }
  if (text[start] === "]") {
    let index = start + 1;
    while (index < text.length) {
      if (text.charCodeAt(index) === 0x07) return index + 1;
      if (text.charCodeAt(index) === 0x1b && text[index + 1] === "\\") return index + 2;
      index += 1;
    }
    return index;
  }
  return Math.min(text.length, start + 1);
}
