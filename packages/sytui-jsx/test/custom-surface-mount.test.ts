import {
  createCustomSurface,
  type CustomSurface,
  type CustomSurfaceRenderContext,
} from "@sytui/core";
import { describe, expect, it } from "vitest";

import {
  lowerSemanticTreeWithMetadata,
  mountCustomSurface,
  resolveViewportElement,
  semanticArtifactsForScene,
  Text,
  type UIElement,
} from "../src/index.ts";

function requiredSurface<Slot>(
  result: ReturnType<typeof createCustomSurface<Slot>>,
): CustomSurface<Slot> {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredProjection(element: UIElement, viewport = { columns: 20, rows: 4 }) {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredArtifacts(projection: ReturnType<typeof requiredProjection>) {
  const result = semanticArtifactsForScene(projection.scene, null);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredNodeId(node: { readonly id: string } | undefined): string {
  if (node === undefined) throw new Error("expected a mounted custom-surface action node");
  return node.id;
}

describe("mountCustomSurface", () => {
  it("mounts bounded descriptor entries with semantic and hit-owner metadata", () => {
    const contexts: CustomSurfaceRenderContext[] = [];
    const surface = requiredSurface(
      createCustomSurface({
        alt: "regional telemetry",
        protocol: "demo.telemetry",
        render: (_slot: readonly string[], context) => {
          contexts.push(context);
          return {
            cells: [
              {
                column: 0,
                row: 0,
                text: "A",
                semanticOwner: "region-a",
                hitOwner: "region.select.a",
              },
            ],
            runs: [
              {
                column: 2,
                row: 1,
                text: "load 42%",
                style: { foreground: "accent", attributes: ["bold"] },
                semanticOwner: "region-a",
              },
            ],
          };
        },
      }),
    );

    const mounted = mountCustomSurface(surface, ["region-a"], {
      id: "telemetry",
      profile: "sytui-unicode-17-narrow-v1",
    });
    const resolved = resolveViewportElement(mounted, { viewport: { columns: 20, rows: 4 } });
    const projection = requiredProjection(mounted);
    const custom = projection.scene.nodes.find((node) => node.props.kind === "custom-surface");
    const actionNode = projection.scene.nodes.find((node) =>
      node.bindings.some((binding) => binding.commandId === "region.select.a"),
    );
    const artifacts = requiredArtifacts(projection);

    expect(resolved.kind).toBe("custom-surface");
    expect(resolved.props).toMatchObject({
      alt: "regional telemetry",
      id: "telemetry",
      protocol: "demo.telemetry",
    });
    expect(resolved.children).toHaveLength(2);
    expect(custom?.semantics).toMatchObject({
      name: "regional telemetry",
      role: "chart",
      value: "regional telemetry",
    });
    expect(actionNode?.semantics).toMatchObject({ name: "region-a", role: "button" });
    expect(actionNode?.style.interaction.focusable).toBe(true);
    expect(actionNode?.style.layout.width).toMatchObject({ kind: "cells", value: 1 });
    expect(actionNode?.bindings).toMatchObject([
      {
        commandId: "region.select.a",
        keyboardRoutes: [{ keys: ["Enter"] }],
        pointerRoutes: [{ button: "primary", gesture: "activate" }],
      },
    ]);
    expect(artifacts.interaction.commandTargets).toContainEqual(
      expect.objectContaining({ commandId: "region.select.a" }),
    );
    expect(artifacts.interaction.focusOrder).toContain(BigInt(requiredNodeId(actionNode)));
    expect(contexts).toHaveLength(2);
    expect(contexts[0]?.profile).toBe("sytui-unicode-17-narrow-v1");
    expect(contexts[0]?.viewport).toEqual({ columns: 20, rows: 4 });
  });

  it("rerenders the same mounted node for resize and keeps a useful fallback", () => {
    const viewports: string[] = [];
    const surface = requiredSurface(
      createCustomSurface({
        alt: "resizable chart",
        protocol: "demo.resize",
        render: (_slot: null, context) => {
          viewports.push(`${context.viewport.columns}x${context.viewport.rows}`);
          return { runs: [] };
        },
      }),
    );
    const mounted = mountCustomSurface(surface, null, {
      fallback: Text({ text: "chart unavailable" }),
    });

    const narrow = resolveViewportElement(mounted, { viewport: { columns: 20, rows: 3 } });
    const wide = resolveViewportElement(mounted, { viewport: { columns: 80, rows: 8 } });
    const fallback = narrow.children[0];

    expect(narrow.kind).toBe("custom-surface");
    expect(wide.kind).toBe("custom-surface");
    expect(viewports).toEqual(["20x3", "80x8"]);
    expect(fallback).toMatchObject({ kind: "text", props: { text: "chart unavailable" } });

    surface.dispose();
    const disposed = resolveViewportElement(mounted, { viewport: { columns: 20, rows: 3 } });
    expect(disposed.children[0]).toMatchObject({
      kind: "text",
      props: { text: "chart unavailable" },
    });
  });

  it("can keep hit owners semantic-only when automatic actions are disabled", () => {
    const surface = requiredSurface(
      createCustomSurface({
        alt: "static map",
        protocol: "demo.static",
        render: () => ({ runs: [{ column: 0, row: 0, text: "map", hitOwner: "site-a" }] }),
      }),
    );
    const projection = requiredProjection(
      mountCustomSurface(surface, null, { autoBindHitOwners: false }),
    );
    const site = projection.scene.nodes.find((node) => node.semantics?.name === "site-a");

    expect(site?.semantics?.role).toBe("cell");
    expect(site?.bindings).toEqual([]);
  });
});
