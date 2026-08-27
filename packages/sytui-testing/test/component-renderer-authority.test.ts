import { describe, expect, it } from "vitest";
import { createInputInteractionArtifactSnapshot, type NativeFrameSnapshot } from "@sytui/host-node";
import { createViewportElement, Overlay, Portal, Text, View, renderElement } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";
import {
  NativeComponentRenderer,
  projectNativeComponentRender,
} from "../src/component-renderer-native.ts";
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
    expect(renderer.output.rendered.frame).toBe(renderer.frame);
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

  it("publishes native portal, overlay, and narrow-viewport content", async () => {
    const element = createViewportElement(
      ({ viewport }) =>
        View({
          children: [
            Text({ text: viewportTextForNative(viewport.columns) }),
            Portal({ target: "main", children: Text({ text: "portal content" }) }),
            Overlay({ layer: "modal", children: Text({ text: "overlay content" }) }),
          ],
        }),
      undefined,
      undefined,
      Text({ text: "fallback" }),
    );
    const renderer = testRender(element, { viewport: { columns: 80, rows: 4 } });

    expect(renderer.screen.text).toContain("wide");
    expect(renderer.screen.text).toContain("portal content");
    expect(renderer.screen.text).toContain("overlay content");
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).toContain("wide");

    await expect(renderer.user.resize({ columns: 20, rows: 3 })).resolves.toMatchObject({
      ok: true,
    });
    expect(renderer.screen.text).toContain("narrow");
    expect(renderer.native.applied).toMatchObject({ columns: 20, rows: 3 });
    expect(renderer.native.applied.nativeFrame).toMatchObject({ columns: 20, rows: 3 });
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).toContain("narrow");
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).toContain("portal content");
    expect(nativeFrameText(renderer.native.applied.nativeFrame)).toContain("overlay content");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("projects deliberately divergent native content into the public frame", () => {
    const renderedResult = renderElement(Text({ text: "typescript source" }), {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 24, rows: 2 },
    });
    const rendered = requireRendered(renderedResult);
    const artifacts = createInputInteractionArtifactSnapshot(rendered.result);
    const native = new NativeComponentRenderer(1n);
    try {
      const divergent = Object.freeze({
        ...rendered,
        element: Text({ text: "native source" }),
      });
      const commit = native.commit({
        artifacts,
        rendered: divergent,
        viewport: { columns: 24, rows: 2 },
      });
      const projected = projectNativeComponentRender(rendered, artifacts, commit);

      expect(captureCellFrameText(projected.rendered.cellFrame)).toContain("native source");
      expect(captureCellFrameText(projected.rendered.cellFrame)).not.toContain("typescript source");
    } finally {
      native.dispose();
    }
  });
});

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

function requireRendered(
  result: ReturnType<typeof renderElement>,
): Extract<ReturnType<typeof renderElement>, { readonly ok: true }>["value"] {
  if (!result.ok) throw new Error("fixture render failed");
  return result.value;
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
