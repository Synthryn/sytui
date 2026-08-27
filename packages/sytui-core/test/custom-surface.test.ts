import { describe, expect, it } from "vitest";

import {
  createCustomSurface,
  renderScene,
  type CustomSurface,
  type CustomSurfaceNativeCell,
  type CustomSurfaceNativeRun,
  type CustomSurfaceNativeOutput,
  type CustomSurfaceRenderContext,
  type CustomSurfaceSnapshot,
  type SceneRenderResult,
  type UnicodeProfileId,
} from "../src/index.ts";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

function requireSurface<Slot>(
  result: ReturnType<typeof createCustomSurface<Slot>>,
): CustomSurface<Slot> {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireSnapshot(
  result: ReturnType<CustomSurface<string>["render"]>,
): CustomSurfaceSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireRender(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nativeOutput(
  context: CustomSurfaceRenderContext,
  cells: readonly CustomSurfaceNativeCell[] = [],
  runs: readonly CustomSurfaceNativeRun[] = [],
  clipped = false,
  malformedTextClusters = 0,
  evidenceOptions: Readonly<{
    readonly frameHash?: string;
    readonly profile?: UnicodeProfileId;
  }> = {},
): CustomSurfaceNativeOutput {
  const spans = [...cells, ...runs].map(({ column, row, text, width }) => ({
    column,
    row,
    text,
    width,
  }));
  return {
    cells,
    clipped,
    evidence: {
      authority: "native",
      columns: context.viewport.columns,
      frameHash: evidenceOptions.frameHash ?? "1",
      profile: evidenceOptions.profile ?? context.profile,
      rows: context.viewport.rows,
      spans,
    },
    malformedTextClusters,
    runs,
  };
}

const customScene: SceneSnapshot = {
  baseRevision: null,
  nodes: [
    {
      bindings: [],
      children: [],
      id: "7",
      kind: "CustomSurface",
      portalTarget: null,
      props: { alt: "fallback", kind: "custom-surface", protocol: "demo.surface" },
      semantics: null,
      style: {
        interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        layout: {
          direction: "column",
          gap: 0,
          height: { kind: "cells", value: 1 },
          overflow: "clip",
          padding: 0,
          width: { kind: "cells", value: 6 },
        },
        paint: { background: "default", emphasis: [], foreground: "default" },
      },
    },
  ],
  revision: "1",
  roots: [{ nodeId: "7", surfaceId: "1" }],
  sessionGeneration: "1",
  spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
  surfaces: [{ columns: 6, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 1 }],
};

describe("SyTUI app-local custom surfaces", () => {
  it("renders typed rich runs through a clipped immutable snapshot", () => {
    const surface = requireSurface(
      createCustomSurface<{ readonly label: string }>({
        alt: "custom label",
        protocol: "demo.surface",
        render: (slot, context) => ({
          runs: [
            {
              column: 0,
              hitOwner: "demo.button",
              row: 0,
              semanticOwner: "demo.label",
              style: { attributes: ["bold"], foreground: "cyan" },
              text: `${slot.label}界!`,
            },
            { column: context.viewport.columns - 1, row: 0, text: "x" },
          ],
        }),
        nativeAdmission: (_, context) =>
          nativeOutput(
            context,
            [],
            [
              {
                column: 2,
                hitOwner: "demo.button",
                row: 0,
                semanticOwner: "demo.label",
                style: { attributes: ["bold"], foreground: "cyan" },
                text: "界!",
                width: 3,
              },
            ],
            true,
          ),
      }),
    );

    const snapshot = requireSnapshot(
      surface.render(
        { label: "A" },
        {
          clip: { column: 2, height: 1, row: 0, width: 3 },
          columns: 5,
          origin: { column: 1, row: 0 },
          rows: 1,
        },
      ),
    );

    expect(snapshot.status).toBe("rendered");
    expect(snapshot.clipped).toBe(true);
    expect(snapshot.runs.map((run) => [run.column, run.text, run.width])).toEqual([[2, "界!", 3]]);
    expect(snapshot.runs[0]).toMatchObject({
      hitOwner: "demo.button",
      semanticOwner: "demo.label",
      style: { attributes: ["bold"], foreground: "cyan" },
    });
    expect(snapshot.accessibleText).toBe("界!");
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.runs)).toBe(true);
    expect(Object.isFrozen(snapshot.runs[0])).toBe(true);
  });

  it("keeps Unicode profile selection semantic and delegates measurement to native output", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "profile fallback",
        protocol: "demo.profile",
        render: () => ({ runs: [{ column: 0, row: 0, text: "界" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 0, row: 0, text: "界", width: 2 }]),
      }),
    );

    const snapshot = requireSnapshot(
      surface.render("slot", {
        columns: 20,
        profile: "sytui-unicode-17-cjk-wide-v1",
        rows: 1,
      }),
    );

    expect(snapshot.profile).toBe("sytui-unicode-17-cjk-wide-v1");
    expect(snapshot.runs).toMatchObject([{ column: 0, row: 0, text: "界", width: 2 }]);

    const mismatchedEvidence = requireSurface(
      createCustomSurface({
        alt: "profile mismatch",
        protocol: "demo.profile-mismatch",
        render: () => ({ runs: [{ column: 0, row: 0, text: "界" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 0, row: 0, text: "界", width: 2 }], false, 0, {
            profile: "sytui-unicode-17-cjk-wide-v1",
          }),
      }),
    );
    expect(mismatchedEvidence.render("slot", { columns: 20, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
  });

  it("rejects native output outside the requested clip or with an invalid frame witness", () => {
    const outsideClip = requireSurface(
      createCustomSurface({
        alt: "clip fallback",
        protocol: "demo.clip",
        render: () => ({ runs: [{ column: 0, row: 0, text: "x" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 0, row: 0, text: "x", width: 1 }]),
      }),
    );
    expect(
      outsideClip.render("slot", {
        clip: { column: 1, height: 1, row: 0, width: 1 },
        columns: 2,
        rows: 1,
      }),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }, ok: false });

    const invalidWitness = requireSurface(
      createCustomSurface({
        alt: "witness fallback",
        protocol: "demo.witness",
        render: () => ({ runs: [{ column: 0, row: 0, text: "x" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 0, row: 0, text: "x", width: 1 }], false, 0, {
            frameHash: "01",
          }),
      }),
    );
    expect(invalidWitness.render("slot", { columns: 2, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
  });

  it("retains a native span at the edge of a 20-column viewport", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "narrow fallback",
        protocol: "demo.narrow",
        render: () => ({ runs: [{ column: 0, row: 0, text: "界" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 18, row: 0, text: "界", width: 2 }]),
      }),
    );

    const snapshot = requireSnapshot(surface.render("slot", { columns: 20, rows: 1 }));
    expect(snapshot.runs).toEqual([
      expect.objectContaining({ column: 18, row: 0, text: "界", width: 2 }),
    ]);
    expect(snapshot.clipped).toBe(false);
  });

  it("accepts native-wrapped runs and keeps malformed input observable", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "wrapped content",
        protocol: "demo.wrap",
        render: () => ({ runs: [{ column: 0, row: 0, text: "ab\ud800c", wrap: true }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(
            context,
            [],
            [
              { column: 0, row: 0, text: "ab", width: 2 },
              { column: 0, row: 1, text: "�c", width: 2 },
            ],
            false,
            1,
          ),
      }),
    );

    const snapshot = requireSnapshot(surface.render("slot", { columns: 2, rows: 3 }));

    expect(snapshot.runs.map((run) => [run.row, run.column, run.text])).toEqual([
      [0, 0, "ab"],
      [1, 0, "�c"],
    ]);
    expect(snapshot.malformedTextClusters).toBe(1);
  });

  it("trusts native cell width and rejects hostile native bounds or overlap", () => {
    const invalidWidth = requireSurface(
      createCustomSurface({
        alt: "invalid cell",
        protocol: "demo.cell",
        render: () => ({ cells: [{ column: 0, row: 0, text: "界", width: 1 }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [{ column: 0, row: 0, text: "界", width: 3 }]),
      }),
    );
    const widthResult = invalidWidth.render("slot", { columns: 4, rows: 1 });
    expect(widthResult).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_UNSAFE_NUMBER" },
      ok: false,
    });

    const overlap = requireSurface(
      createCustomSurface({
        alt: "overlap",
        protocol: "demo.overlap",
        render: () => ({
          cells: [{ column: 0, row: 0, text: "界" }],
          runs: [{ column: 1, row: 0, text: "x" }],
        }),
        nativeAdmission: (_, context) =>
          nativeOutput(
            context,
            [{ column: 0, row: 0, text: "界", width: 2 }],
            [{ column: 1, row: 0, text: "x", width: 1 }],
          ),
      }),
    );
    expect(overlap.render("slot", { columns: 4, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });

    const zeroWidth = requireSurface(
      createCustomSurface({
        alt: "zero width",
        protocol: "demo.zero-width",
        render: () => ({ runs: [{ column: 0, row: 0, text: "x" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 0, row: 0, text: "x", width: 0 }]),
      }),
    );
    expect(zeroWidth.render("slot", { columns: 4, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_UNSAFE_NUMBER" },
      ok: false,
    });
  });

  it("fails closed at the configured resource boundary", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "bounded",
        limits: { maxOutputSpans: 1, maxRuns: 2 },
        protocol: "demo.limit",
        render: () => ({
          runs: [
            { column: 0, row: 0, text: "a" },
            { column: 0, row: 1, text: "b" },
          ],
        }),
        nativeAdmission: (_, context) =>
          nativeOutput(
            context,
            [],
            [
              { column: 0, row: 0, text: "a", width: 1 },
              { column: 0, row: 1, text: "b", width: 1 },
            ],
          ),
      }),
    );

    expect(surface.render("slot", { columns: 2, rows: 2 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
      ok: false,
    });
  });

  it("returns semantic fallback after deterministic one-shot disposal", () => {
    let disposed = 0;
    const surface = requireSurface(
      createCustomSurface({
        alt: "fallback description",
        onDispose: () => {
          disposed += 1;
        },
        protocol: "demo.lifecycle",
        render: () => ({ runs: [{ column: 0, row: 0, text: "live" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 0, row: 0, text: "live", width: 4 }]),
      }),
    );

    const first = surface.dispose();
    const second = surface.dispose();
    expect(first).toBe(second);
    expect(disposed).toBe(1);
    expect(surface.disposed).toBe(true);

    const fallback = requireSnapshot(surface.render("slot", { columns: 4, rows: 1 }));
    expect(fallback).toMatchObject({
      accessibleText: "fallback description",
      fallbackReason: "disposed",
      runs: [],
      status: "fallback",
    });

    const bounded = requireSurface(
      createCustomSurface({
        alt: "bounded fallback",
        limits: { maxCells: 1 },
        protocol: "demo.bounded",
        render: () => ({ runs: [] }),
        nativeAdmission: (_, context) => nativeOutput(context),
      }),
    );
    bounded.dispose();
    expect(bounded.render("slot", { columns: 2, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
      ok: false,
    });
  });

  it("uses an explicit fallback without invoking native admission", () => {
    let admissions = 0;
    const surface = requireSurface(
      createCustomSurface({
        alt: "explicit fallback",
        protocol: "demo.explicit",
        render: () => ({ runs: [{ column: 0, row: 0, text: "live" }] }),
        nativeAdmission: (_, context) => {
          admissions += 1;
          return nativeOutput(context, [], [{ column: 0, row: 0, text: "live", width: 4 }]);
        },
      }),
    );

    const fallback = requireSnapshot(surface.fallback({ columns: 20, rows: 1 }));
    expect(fallback).toMatchObject({
      accessibleText: "explicit fallback",
      fallbackReason: "explicit",
      nativeEvidence: null,
      status: "fallback",
    });
    expect(admissions).toBe(0);
  });

  it("projects a keyed snapshot into the immutable scene frame", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "fallback",
        protocol: "demo.surface",
        render: () => ({
          runs: [
            {
              column: 1,
              row: 0,
              semanticOwner: "demo.label",
              style: { foreground: "cyan" },
              text: "X界",
            },
          ],
        }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 1, row: 0, text: "X界", width: 3 }]),
      }),
    );
    const snapshot = requireSnapshot(surface.render("slot", { columns: 6, rows: 1 }));
    const rendered = requireRender(
      renderScene(customScene, {
        customSurfaces: { "7": snapshot },
        viewport: { columns: 6, rows: 1 },
      }),
    );

    expect(rendered.frame.spans).toEqual([
      expect.objectContaining({
        row: 0,
        semanticOwner: "1",
        startColumn: 1,
        text: "X界",
        width: 3,
      }),
    ]);
  });

  it("re-admits unbranded snapshots and binds their node identity", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "fallback",
        protocol: "demo.surface",
        render: () => ({ runs: [{ column: 1, row: 0, text: "X" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 1, row: 0, text: "X", width: 1 }]),
      }),
    );
    const snapshot = structuredClone(
      requireSnapshot(surface.render("slot", { columns: 6, rows: 1 })),
    );

    expect(
      renderScene(customScene, {
        customSurfaces: { "7": snapshot },
        viewport: { columns: 6, rows: 1 },
      }),
    ).toMatchObject({
      ok: true,
    });
    expect(
      renderScene(customScene, {
        customSurfaces: { "7": { ...snapshot, protocol: "other.surface" } },
        viewport: { columns: 6, rows: 1 },
      }),
    ).toMatchObject({
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
      ok: false,
    });
    expect(
      renderScene(customScene, {
        customSurfaces: { "7": { ...snapshot, columns: 5 } },
        viewport: { columns: 6, rows: 1 },
      }),
    ).toMatchObject({
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
      ok: false,
    });
  });

  it("rejects accessor-backed snapshots before traversing hostile content", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "fallback",
        protocol: "demo.surface",
        render: () => ({ runs: [{ column: 0, row: 0, text: "safe" }] }),
        nativeAdmission: (_, context) =>
          nativeOutput(context, [], [{ column: 0, row: 0, text: "safe", width: 4 }]),
      }),
    );
    const snapshot = requireSnapshot(surface.render("slot", { columns: 6, rows: 1 }));
    const hostile = { ...snapshot };
    Object.defineProperty(hostile, "runs", {
      enumerable: true,
      get: () => snapshot.runs,
    });

    expect(
      renderScene(customScene, {
        customSurfaces: { "7": hostile },
        viewport: { columns: 6, rows: 1 },
      }),
    ).toMatchObject({
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
      ok: false,
    });
  });
});
