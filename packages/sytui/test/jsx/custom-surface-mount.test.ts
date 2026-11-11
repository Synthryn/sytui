import {
  createCustomSurface,
  type CustomSurface,
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
  type CustomSurfaceStyle,
} from "../../src/core/index.ts";
import { describe, expect, it } from "vitest";
import type { ContractResult } from "../../src/spec/index.ts";
import * as publicJsx from "../../src/jsx/index.ts";
import { readFile } from "node:fs/promises";

import {
  mountCustomSurface,
  resolveViewportElement,
  Text,
  createViewportElement,
  type CustomSurfaceMountOptions,
} from "../../src/jsx/index.ts";
import {
  createRenderContext,
  withNativeAdmission,
  type NativeSurfaceAdmission,
} from "../../src/jsx/native-admission.ts";

function requiredSurface<Slot>(
  result: ReturnType<typeof createCustomSurface<Slot>>,
): CustomSurface<Slot> {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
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
    const packageJson = await readFile(new URL("../../package.json", import.meta.url), "utf8");
    expect(packageJson).not.toContain('"./_private/native-admission"');
  });
});
