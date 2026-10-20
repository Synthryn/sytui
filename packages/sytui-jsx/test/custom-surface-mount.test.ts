import {
  createCustomSurface,
  type CustomSurface,
  type CustomSurfaceRenderContext,
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
  type CustomSurfaceStyle,
} from "@sytui/core";
import { describe, expect, it } from "vitest";
import type { ContractResult } from "@sytui/spec";
import * as publicJsx from "../src/index.ts";
import { readFile } from "node:fs/promises";

import {
  lowerSemanticTreeWithMetadata,
  mountCustomSurface,
  resolveViewportElement,
  semanticArtifactsForScene,
  Text,
  View,
  createViewportElement,
  type CustomSurfaceMountOptions,
  type UIActionBinding,
  type UIElement,
} from "../src/index.ts";
import {
  createRenderContext,
  withNativeAdmission,
  type NativeSurfaceAdmission,
} from "../src/native-admission.ts";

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

function nativeStyle(value: CustomSurfaceStyle | undefined) {
  return {
    attributes: value?.attributes ?? [],
    background: value?.background ?? "default",
    foreground: value?.foreground ?? "default",
  };
}

function nativeSnapshot(
  descriptor: CustomSurfaceRenderDescriptor,
  runWidths?: readonly number[],
): CustomSurfaceSnapshot {
  const cell = (entry: CustomSurfaceRenderDescriptor["content"]["cells"][number]) => ({
    column: entry.column,
    hitOwner: entry.hitOwner ?? null,
    row: entry.row,
    semanticOwner: entry.semanticOwner ?? entry.hitOwner ?? "custom-surface",
    style: nativeStyle(entry.style),
    text: entry.text,
    width: 1,
  });
  const run = (entry: CustomSurfaceRenderDescriptor["content"]["runs"][number], index: number) => ({
    column: entry.column,
    hitOwner: entry.hitOwner ?? null,
    row: entry.row,
    semanticOwner: entry.semanticOwner ?? entry.hitOwner ?? "custom-surface",
    style: nativeStyle(entry.style),
    text: entry.text,
    width: runWidths?.[index] ?? Math.max(1, entry.text.length),
  });
  const cells = descriptor.content.cells.map(cell);
  const runs = descriptor.content.runs.map(run);
  const entries = [...cells, ...runs];
  const spans = entries.map(({ column, row, text, width }) => ({ column, row, text, width }));
  return {
    accessibleText: entries
      .toSorted((left, right) => left.row - right.row || left.column - right.column)
      .map((entry) => entry.text)
      .join(""),
    alt: descriptor.alt,
    cells,
    clipped: false,
    clip: descriptor.context.clip,
    columns: descriptor.context.viewport.columns,
    fallbackReason: null,
    kind: "custom-surface",
    malformedTextClusters: 0,
    nativeEvidence: {
      columns: descriptor.context.viewport.columns,
      frameHash: "1",
      profile: descriptor.context.profile,
      rows: descriptor.context.viewport.rows,
      spans,
    },
    origin: descriptor.context.origin,
    profile: descriptor.context.profile,
    protocol: descriptor.protocol,
    rows: descriptor.context.viewport.rows,
    runs,
    status: "rendered",
  };
}

function admitSnapshot(
  descriptor: CustomSurfaceRenderDescriptor,
): ContractResult<CustomSurfaceSnapshot> {
  return { ok: true, value: nativeSnapshot(descriptor) };
}

function admitSnapshotWithRunWidths(
  descriptor: CustomSurfaceRenderDescriptor,
  runWidths: readonly number[],
): ContractResult<CustomSurfaceSnapshot> {
  return { ok: true, value: nativeSnapshot(descriptor, runWidths) };
}

describe("mountCustomSurface", () => {
  it("preserves node-scoped action keys until final scene projection", () => {
    const surface = requiredSurface(
      createCustomSurface({
        alt: "keyed surface",
        protocol: "demo.keyed",
        render: () => ({ runs: [] }),
      }),
    );
    const mount = (key: string) =>
      mountCustomSurface(surface, null, {
        key,
        bindings: [{ actionKey: "open", commandId: "surface.open" }],
        nativeAdmission: admitSnapshot,
      });
    const first = requiredProjection(View({ children: [mount("first"), mount("second")] }));
    const second = requiredProjection(View({ children: [mount("first"), mount("second")] }));
    const keyedIds = first.scene.nodes
      .filter((node) => node.bindings.some((binding) => binding.commandId === "surface.open"))
      .map((node) => node.bindings[0]?.actionId);
    const repeatedIds = second.scene.nodes
      .filter((node) => node.bindings.some((binding) => binding.commandId === "surface.open"))
      .map((node) => node.bindings[0]?.actionId);

    expect(keyedIds).toHaveLength(2);
    expect(keyedIds).toEqual(repeatedIds);
    expect(new Set(keyedIds)).toHaveProperty("size", 2);
    const projectedBindings = first.scene.nodes.flatMap((node) => node.bindings);
    expect(projectedBindings).toHaveLength(2);
    expect(projectedBindings.every((binding) => !("actionKey" in binding))).toBe(true);

    const mounted = mount("retained");
    const resolved = resolveViewportElement(mounted, { viewport: { columns: 20, rows: 4 } });
    expect(resolved.props.bindings).toMatchObject([{ actionKey: "open" }]);
    const projected = requiredProjection(mounted);
    const retainedBinding = projected.scene.nodes
      .flatMap((node) => node.bindings)
      .find((binding) => binding.commandId === "surface.open");
    expect(retainedBinding).toBeDefined();
    expect(retainedBinding).not.toHaveProperty("actionKey");

    const explicitBinding: UIActionBinding = { actionId: "42", commandId: "surface.explicit" };
    Reflect.set(explicitBinding, "actionKey", { invalid: true });
    const explicit = requiredProjection(
      mountCustomSurface(surface, null, {
        bindings: [explicitBinding],
        nativeAdmission: admitSnapshot,
      }),
    );
    expect(explicit.scene.nodes.flatMap((node) => node.bindings)[0]?.actionId).toBe("42");

    const legacy = requiredProjection(
      mountCustomSurface(surface, null, {
        bindings: [{ commandId: "surface.legacy" }],
        nativeAdmission: admitSnapshot,
      }),
    );
    expect(legacy.scene.nodes.flatMap((node) => node.bindings)[0]).toMatchObject({
      commandId: "surface.legacy",
    });
    expect(legacy.scene.nodes.flatMap((node) => node.bindings)[0]).not.toHaveProperty("actionKey");
  });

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
      nativeAdmission: admitSnapshot,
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
      value: "Aload 42%",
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

  it("uses admitted native widths for graphemes and ambiguous-width profiles", () => {
    const profiles: string[] = [];
    const surface = requiredSurface(
      createCustomSurface({
        alt: "profiled text",
        protocol: "demo.profiled-text",
        render: (_slot: null, context) => {
          profiles.push(context.profile);
          return {
            runs: [
              { column: 0, row: 0, text: "e\u0301", style: { foreground: "accent" } },
              { column: 2, row: 0, text: "x" },
              { column: 0, row: 1, text: "👩‍💻", hitOwner: "emoji.activate" },
              { column: 3, row: 1, text: "x" },
              { column: 0, row: 2, text: "·", style: { foreground: "accent" } },
              { column: 3, row: 2, text: "x" },
              { column: 0, row: 3, text: "·", style: { foreground: "accent" } },
              { column: 3, row: 3, text: "x" },
            ],
          };
        },
      }),
    );
    const mounted = mountCustomSurface(surface, null, {
      nativeAdmission: (descriptor) =>
        admitSnapshotWithRunWidths(descriptor, [1, 1, 2, 1, 2, 1, 2, 1]),
      profile: "sytui-unicode-17-cjk-wide-v1",
    });
    const resolved = resolveViewportElement(mounted, { viewport: { columns: 4, rows: 4 } });
    const defaultResolved = resolveViewportElement(
      mountCustomSurface(surface, null, {
        nativeAdmission: (descriptor) =>
          admitSnapshotWithRunWidths(descriptor, [1, 1, 2, 1, 1, 1, 1, 1]),
      }),
      { viewport: { columns: 4, rows: 4 } },
    );

    expect(resolved.children.map((row) => row.children.map((child) => child.props.text))).toEqual([
      ["e\u0301", " ", "x"],
      ["👩‍💻", " ", "x"],
      ["·", " ", "x"],
      ["·", " ", "x"],
    ]);
    const resolvedEntries = resolved.children.flatMap((row) => row.children);
    expect(
      resolvedEntries.find((child) => child.props.text === "e\u0301")?.props.style,
    ).toMatchObject({
      layout: { width: { kind: "cells", value: 1 } },
    });
    expect(resolvedEntries.find((child) => child.props.text === "👩‍💻")?.props).toMatchObject({
      semantics: { role: "button" },
      style: { layout: { width: { kind: "cells", value: 2 } } },
    });
    expect(
      resolvedEntries.filter((child) => child.props.text === "·").map((child) => child.props),
    ).toMatchObject([
      { style: { layout: { width: { kind: "cells", value: 2 } } } },
      { style: { layout: { width: { kind: "cells", value: 2 } } } },
    ]);
    expect(profiles).toEqual(["sytui-unicode-17-cjk-wide-v1", "sytui-unicode-17-narrow-v1"]);
    expect(
      defaultResolved.children.map((row) => row.children.map((child) => child.props.text)),
    ).toContainEqual(["·", "  ", "x"]);
    expect(
      defaultResolved.children
        .flatMap((row) => row.children)
        .filter((child) => child.props.text === "·")
        .map((child) => child.props),
    ).toMatchObject([
      { style: { layout: { width: { kind: "cells", value: 1 } } } },
      { style: { layout: { width: { kind: "cells", value: 1 } } } },
    ]);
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
      mountCustomSurface(surface, null, {
        autoBindHitOwners: false,
        nativeAdmission: admitSnapshot,
      }),
    );
    const site = projection.scene.nodes.find((node) => node.semantics?.name === "site-a");

    expect(site?.semantics?.role).toBe("cell");
    expect(site?.bindings).toEqual([]);
  });

  it("does not project an unadmitted descriptor", () => {
    const surface = requiredSurface(
      createCustomSurface({
        alt: "unsafe fallback",
        limits: { maxRuns: 1 },
        protocol: "demo.unadmitted",
        render: () => ({
          runs: [
            { column: 0, row: 0, text: "first", semanticOwner: "owner" },
            { column: 1, row: 0, text: "second", style: { attributes: ["bold", "bold"] } },
          ],
        }),
      }),
    );
    const options: CustomSurfaceMountOptions = {};
    Reflect.set(options, "profile", "unsupported-profile");
    const resolved = resolveViewportElement(mountCustomSurface(surface, null, options), {
      viewport: { columns: 20, rows: 1 },
    });

    expect(resolved.children).toEqual([
      expect.objectContaining({ kind: "text", props: { text: "unsafe fallback" } }),
    ]);
    expect(resolved.children.some((child) => child.props.text === "first")).toBe(false);
  });

  it("keeps an admitted empty frame blank instead of showing fallback text", () => {
    const surface = requiredSurface(
      createCustomSurface({
        alt: "empty frame",
        protocol: "demo.empty-frame",
        render: () => ({ cells: [], runs: [] }),
      }),
    );
    const resolved = resolveViewportElement(
      mountCustomSurface(surface, null, { nativeAdmission: admitSnapshot }),
      { viewport: { columns: 20, rows: 1 } },
    );

    expect(resolved.children).toEqual([]);
  });

  it("rejects app admission when the renderer supplies authoritative admission", () => {
    const surface = requiredSurface(
      createCustomSurface({
        alt: "authority",
        protocol: "demo.authority",
        render: () => ({ runs: [{ column: 0, row: 0, text: "source" }] }),
      }),
    );
    const mounted = mountCustomSurface(surface, null, { nativeAdmission: admitSnapshot });

    expect(() =>
      resolveViewportElement(mounted, createRenderContext({ columns: 20, rows: 1 }, admitSnapshot)),
    ).toThrow(/cannot override renderer authority/u);
  });

  it("keeps admission authority out of the public JSX context and prevents overwrite", () => {
    const first: NativeSurfaceAdmission = (descriptor) => admitSnapshot(descriptor);
    const second: NativeSurfaceAdmission = (descriptor) => admitSnapshot(descriptor);
    const options = {};
    withNativeAdmission(options, first);
    expect(() => withNativeAdmission(options, second)).toThrow(/cannot be overwritten/u);
    expect(() => withNativeAdmission(options, first)).not.toThrow();
    expect(publicJsx).not.toHaveProperty("createRenderContext");
    expect(publicJsx).not.toHaveProperty("withNativeAdmission");

    let observed: object | undefined;
    const mounted = createViewportElement((context) => {
      observed = context;
      return Text({ text: "app" });
    });
    resolveViewportElement(mounted, createRenderContext({ columns: 20, rows: 1 }, first));
    expect(observed).toEqual({ viewport: { columns: 20, rows: 1 } });
  });

  it("does not publish the low-level admission subpath", async () => {
    const packageJson = await readFile(new URL("../package.json", import.meta.url), "utf8");
    expect(packageJson).not.toContain('"./_private/native-admission"');
  });
});
