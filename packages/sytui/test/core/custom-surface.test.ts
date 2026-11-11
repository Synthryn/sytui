import { describe, expect, it } from "vitest";

import {
  createCustomSurface,
  type CustomSurface,
  type CustomSurfaceRenderContext,
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
  type CustomSurfaceCell,
  type CustomSurfaceRun,
  type StyleAttribute,
  type UnicodeProfileId,
} from "../../src/core/index.ts";
import {
  admitCustomSurfaceSnapshot,
  admitNativeCustomSurfaceSnapshot,
} from "../../src/core/custom-surface-admission.ts";
import {
  registerCustomSurfaceNativeReceipt,
  registerCustomSurfaceNativeSession,
} from "../../src/core/custom-surface-authority.ts";
import { customSurfaceFailure } from "../../src/core/custom-surface-errors.ts";
import type { ContractResult } from "../../src/spec/index.ts";

function requireSurface<Slot>(
  result: ReturnType<typeof createCustomSurface<Slot>>,
): CustomSurface<Slot> {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireDescriptor(
  result: ContractResult<CustomSurfaceRenderDescriptor | CustomSurfaceSnapshot>,
): CustomSurfaceRenderDescriptor {
  if (!result.ok) throw new Error(result.error.code);
  if (result.value.kind !== "custom-surface-render") throw new Error("expected render descriptor");
  return result.value;
}

function requireSnapshot(result: ContractResult<CustomSurfaceSnapshot>): CustomSurfaceSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireRenderedSnapshot(
  result: ContractResult<CustomSurfaceRenderDescriptor | CustomSurfaceSnapshot>,
): CustomSurfaceSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  if (result.value.kind !== "custom-surface") throw new Error("expected custom surface snapshot");
  return result.value;
}

type NativeSurfaceStyle = Readonly<{
  readonly foreground?: string;
  readonly background?: string;
  readonly attributes?: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}>;

type NativeSurfaceEntry = Readonly<{
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
  readonly style?: NativeSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}>;

function nativeOutput(
  context: CustomSurfaceRenderContext,
  cells: readonly NativeSurfaceEntry[] = [],
  runs: readonly NativeSurfaceEntry[] = [],
  clipped = false,
  malformedTextClusters = 0,
  evidenceOptions: Readonly<{
    readonly frameHash?: string;
    readonly profile?: UnicodeProfileId;
  }> = {},
): NativeSurfaceOutput {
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

type NativeSurfaceOutput = Readonly<{
  readonly cells: readonly NativeSurfaceEntry[];
  readonly clipped: boolean;
  readonly evidence: Readonly<{
    readonly columns: number;
    readonly frameHash: string;
    readonly profile: UnicodeProfileId;
    readonly rows: number;
    readonly spans: readonly {
      readonly column: number;
      readonly row: number;
      readonly text: string;
      readonly width: number;
    }[];
  }>;
  readonly malformedTextClusters: number;
  readonly runs: readonly NativeSurfaceEntry[];
}>;

function renderWithNative<Slot>(
  surface: CustomSurface<Slot>,
  slot: Slot,
  options: Parameters<CustomSurface<Slot>["render"]>[1],
  output: (context: CustomSurfaceRenderContext) => NativeSurfaceOutput,
): ContractResult<CustomSurfaceSnapshot> {
  const descriptorResult = surface.render(slot, options);
  if (!descriptorResult.ok) return descriptorResult;
  if (descriptorResult.value.kind !== "custom-surface-render") {
    throw new Error("expected render descriptor");
  }
  const native = output(descriptorResult.value.context);
  const entries = [...native.cells, ...native.runs].toSorted(
    (left, right) => left.row - right.row || left.column - right.column,
  );
  const session = Object.freeze({});
  registerCustomSurfaceNativeSession(session);
  const receipt = Object.freeze(() => true);
  registerCustomSurfaceNativeReceipt(descriptorResult.value, receipt, session);
  try {
    return {
      ok: true,
      value: admitNativeCustomSurfaceSnapshot(
        descriptorResult.value,
        {
          accessibleText:
            entries.length === 0
              ? descriptorResult.value.context.fallbackText
              : entries.map((entry) => entry.text).join(""),
          alt: descriptorResult.value.alt,
          cells: native.cells,
          clipped: native.clipped,
          clip: descriptorResult.value.context.clip,
          columns: descriptorResult.value.context.viewport.columns,
          fallbackReason: null,
          kind: "custom-surface",
          malformedTextClusters: native.malformedTextClusters,
          nativeEvidence: native.evidence,
          origin: descriptorResult.value.context.origin,
          profile: descriptorResult.value.context.profile,
          protocol: descriptorResult.value.protocol,
          rows: descriptorResult.value.context.viewport.rows,
          runs: native.runs,
          status: "rendered",
        },
        receipt,
        session,
      ),
    };
  } catch (cause: unknown) {
    return customSurfaceFailure(cause);
  }
}

const emptyCustomSurfaceRender = () => ({ runs: [] });

describe("SyTUI app-local custom surfaces", () => {
  it("returns an immutable semantic descriptor before native admission", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "descriptor fallback",
        protocol: "demo.descriptor",
        render: () => ({
          cells: [{ column: 0, row: 0, text: "A" }],
          runs: [{ column: 1, row: 0, text: "界", wrap: true }],
        }),
      }),
    );

    const descriptor = requireDescriptor(surface.render("slot", { columns: 4, rows: 2 }));
    expect(descriptor).toMatchObject({
      alt: "descriptor fallback",
      content: {
        cells: [{ column: 0, row: 0, text: "A" }],
        runs: [{ column: 1, row: 0, text: "界", wrap: true }],
      },
      kind: "custom-surface-render",
      protocol: "demo.descriptor",
    });
    expect(Object.isFrozen(descriptor)).toBe(true);
    expect(Object.isFrozen(descriptor.content)).toBe(true);
    expect(Object.isFrozen(descriptor.content.cells)).toBe(true);
    expect(Object.isFrozen(descriptor.content.runs)).toBe(true);
  });

  it("keeps caller-supplied native callbacks outside the semantic descriptor", () => {
    let callbackInvoked = false;
    const options = Object.assign(
      {
        alt: "descriptor-only fallback",
        protocol: "demo.descriptor-only",
        render: () => ({ runs: [{ column: 0, row: 0, text: "A" }] }),
      },
      {
        nativeAdmission: () => {
          callbackInvoked = true;
          return {};
        },
      },
    );
    const surface = requireSurface(createCustomSurface(options));

    const result = surface.render("slot", { columns: 2, rows: 1 });
    expect(result).toMatchObject({ ok: true, value: { kind: "custom-surface-render" } });
    expect(callbackInvoked).toBe(false);
  });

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
      }),
    );

    const snapshot = requireSnapshot(
      renderWithNative(
        surface,
        { label: "A" },
        {
          clip: { column: 2, height: 1, row: 0, width: 3 },
          columns: 5,
          origin: { column: 1, row: 0 },
          rows: 1,
        },
        (context) =>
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
      }),
    );

    const snapshot = requireSnapshot(
      renderWithNative(
        surface,
        "slot",
        {
          columns: 20,
          profile: "sytui-unicode-17-cjk-wide-v1",
          rows: 1,
        },
        (context) => nativeOutput(context, [], [{ column: 0, row: 0, text: "界", width: 2 }]),
      ),
    );

    expect(snapshot.profile).toBe("sytui-unicode-17-cjk-wide-v1");
    expect(snapshot.runs).toMatchObject([{ column: 0, row: 0, text: "界", width: 2 }]);

    const mismatchedEvidence = requireSurface(
      createCustomSurface({
        alt: "profile mismatch",
        protocol: "demo.profile-mismatch",
        render: () => ({ runs: [{ column: 0, row: 0, text: "界" }] }),
      }),
    );
    expect(
      renderWithNative(mismatchedEvidence, "slot", { columns: 20, rows: 1 }, (context) =>
        nativeOutput(context, [], [{ column: 0, row: 0, text: "界", width: 2 }], false, 0, {
          profile: "sytui-unicode-17-cjk-wide-v1",
        }),
      ),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }, ok: false });
  });

  it("rejects native output outside the requested clip or with an invalid frame witness", () => {
    const outsideClip = requireSurface(
      createCustomSurface({
        alt: "clip fallback",
        protocol: "demo.clip",
        render: () => ({ runs: [{ column: 0, row: 0, text: "x" }] }),
      }),
    );
    expect(
      renderWithNative(
        outsideClip,
        "slot",
        {
          clip: { column: 1, height: 1, row: 0, width: 1 },
          columns: 2,
          rows: 1,
        },
        (context) => nativeOutput(context, [], [{ column: 0, row: 0, text: "x", width: 1 }]),
      ),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }, ok: false });

    const invalidWitness = requireSurface(
      createCustomSurface({
        alt: "witness fallback",
        protocol: "demo.witness",
        render: () => ({ runs: [{ column: 0, row: 0, text: "x" }] }),
      }),
    );
    expect(
      renderWithNative(invalidWitness, "slot", { columns: 2, rows: 1 }, (context) =>
        nativeOutput(context, [], [{ column: 0, row: 0, text: "x", width: 1 }], false, 0, {
          frameHash: "01",
        }),
      ),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }, ok: false });
  });

  it("retains a native span at the edge of a 20-column viewport", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "narrow fallback",
        protocol: "demo.narrow",
        render: () => ({ runs: [{ column: 0, row: 0, text: "界" }] }),
      }),
    );

    const snapshot = requireSnapshot(
      renderWithNative(surface, "slot", { columns: 20, rows: 1 }, (context) =>
        nativeOutput(context, [], [{ column: 18, row: 0, text: "界", width: 2 }]),
      ),
    );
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
      }),
    );

    const snapshot = requireSnapshot(
      renderWithNative(surface, "slot", { columns: 2, rows: 3 }, (context) =>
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
      ),
    );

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
        render: () => ({ cells: [{ column: 0, row: 0, text: "界" }] }),
      }),
    );
    const widthResult = renderWithNative(invalidWidth, "slot", { columns: 4, rows: 1 }, (context) =>
      nativeOutput(context, [{ column: 0, row: 0, text: "界", width: 3 }]),
    );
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
      }),
    );
    expect(
      renderWithNative(overlap, "slot", { columns: 4, rows: 1 }, (context) =>
        nativeOutput(
          context,
          [{ column: 0, row: 0, text: "界", width: 2 }],
          [{ column: 1, row: 0, text: "x", width: 1 }],
        ),
      ),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" }, ok: false });

    const zeroWidth = requireSurface(
      createCustomSurface({
        alt: "zero width",
        protocol: "demo.zero-width",
        render: () => ({ runs: [{ column: 0, row: 0, text: "x" }] }),
      }),
    );
    expect(
      renderWithNative(zeroWidth, "slot", { columns: 4, rows: 1 }, (context) =>
        nativeOutput(context, [], [{ column: 0, row: 0, text: "x", width: 0 }]),
      ),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_UNSAFE_NUMBER" }, ok: false });
  });

  it("leaves CellSurface resource admission to the native renderer", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "bounded",
        limits: { maxOutputSpans: 2, maxRuns: 2 },
        protocol: "demo.limit",
        render: () => ({
          runs: [
            { column: 0, row: 0, text: "a" },
            { column: 0, row: 1, text: "b" },
          ],
        }),
      }),
    );

    expect(surface.render("slot", { columns: 2, rows: 2 })).toMatchObject({
      ok: true,
      value: {
        kind: "custom-surface-render",
        limits: { maxOutputSpans: 2, maxRuns: 2 },
      },
    });
  });

  it("preflights oversized semantic arrays before reading their entries", () => {
    let cellReads = 0;
    let runReads = 0;
    const cells = new Proxy(Array.from<CustomSurfaceCell>({ length: 2 }), {
      getOwnPropertyDescriptor(target, property) {
        cellReads += 1;
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });
    const runs = new Proxy(Array.from<CustomSurfaceRun>({ length: 2 }), {
      getOwnPropertyDescriptor(target, property) {
        runReads += 1;
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });
    const cellsSurface = requireSurface(
      createCustomSurface({
        alt: "bounded cells",
        limits: { maxCells: 1 },
        protocol: "demo.bounded-cells",
        render: () => ({ cells }),
      }),
    );
    const runsSurface = requireSurface(
      createCustomSurface({
        alt: "bounded runs",
        limits: { maxRuns: 1 },
        protocol: "demo.bounded-runs",
        render: () => ({ runs }),
      }),
    );

    expect(cellsSurface.render("slot", { columns: 1, rows: 1 })).toMatchObject({
      error: {
        code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        received: ["custom surface cells=2"],
      },
      ok: false,
    });
    expect(runsSurface.render("slot", { columns: 1, rows: 1 })).toMatchObject({
      error: {
        code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        received: ["custom surface runs=2"],
      },
      ok: false,
    });
    expect(cellReads).toBe(1);
    expect(runReads).toBe(1);
  });

  it("clamps caller limits to native ceilings before reading oversized arrays", () => {
    let cellReads = 0;
    const cells = new Proxy(Array.from<CustomSurfaceCell>({ length: 65_537 }), {
      getOwnPropertyDescriptor(target, property) {
        cellReads += 1;
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });
    const surface = requireSurface(
      createCustomSurface({
        alt: "native ceiling",
        limits: { maxCells: 65_537 },
        protocol: "demo.native-ceiling",
        render: () => ({ cells }),
      }),
    );

    expect(surface.render("slot", { columns: 1, rows: 1 })).toMatchObject({
      error: {
        code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        received: ["custom surface cells=65537"],
      },
      ok: false,
    });
    expect(cellReads).toBe(1);
  });

  it("bounds style attributes before reading or validating their entries", () => {
    let attributeReads = 0;
    const attributes = new Proxy(
      ["bold", "dim", "inverse", "italic", "underline", "bold"] satisfies StyleAttribute[],
      {
        getOwnPropertyDescriptor(target, property) {
          attributeReads += 1;
          return Reflect.getOwnPropertyDescriptor(target, property);
        },
      },
    );
    const surface = requireSurface(
      createCustomSurface({
        alt: "style attributes",
        protocol: "demo.style-attributes",
        render: () => ({
          runs: [{ column: 0, row: 0, style: { attributes }, text: "x" }],
        }),
      }),
    );

    expect(surface.render("slot", { columns: 1, rows: 1 })).toMatchObject({
      error: {
        code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        received: ["style attributes=6"],
      },
      ok: false,
    });
    expect(attributeReads).toBe(1);
  });

  it("rejects duplicate and unsupported style attributes at the semantic boundary", () => {
    const unsupportedAttributes = Object.defineProperty(["bold"] satisfies StyleAttribute[], "0", {
      value: "strike",
    });
    const duplicate = requireSurface(
      createCustomSurface({
        alt: "duplicate style attributes",
        protocol: "demo.duplicate-style-attributes",
        render: () => ({
          runs: [{ column: 0, row: 0, style: { attributes: ["bold", "bold"] }, text: "x" }],
        }),
      }),
    );
    const unsupported = requireSurface(
      createCustomSurface({
        alt: "unsupported style attribute",
        protocol: "demo.unsupported-style-attribute",
        render: () => ({
          runs: [{ column: 0, row: 0, style: { attributes: unsupportedAttributes }, text: "x" }],
        }),
      }),
    );

    expect(duplicate.render("slot", { columns: 1, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
    expect(unsupported.render("slot", { columns: 1, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
  });

  it("accepts exact semantic cardinality and text budgets", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "exact limits",
        limits: {
          maxCells: 1,
          maxRuns: 1,
          maxTextBytes: 3,
          maxTextUnits: 2,
        },
        protocol: "demo.exact-limits",
        render: () => ({
          cells: [{ column: 0, row: 0, text: "é" }],
          runs: [{ column: 1, row: 0, text: "a" }],
        }),
      }),
    );

    expect(surface.render("slot", { columns: 2, rows: 1 })).toMatchObject({
      ok: true,
      value: {
        content: {
          cells: [{ text: "é" }],
          runs: [{ text: "a" }],
        },
      },
    });
  });

  it("rejects aggregate semantic text units or bytes beyond their exact limits", () => {
    const unitsSurface = requireSurface(
      createCustomSurface({
        alt: "text units",
        limits: { maxTextBytes: 4, maxTextUnits: 1 },
        protocol: "demo.text-units",
        render: () => ({
          runs: [
            { column: 0, row: 0, text: "é" },
            { column: 1, row: 0, text: "a" },
          ],
        }),
      }),
    );
    const bytesSurface = requireSurface(
      createCustomSurface({
        alt: "text bytes",
        limits: { maxTextBytes: 2, maxTextUnits: 2 },
        protocol: "demo.text-bytes",
        render: () => ({
          runs: [
            { column: 0, row: 0, text: "é" },
            { column: 1, row: 0, text: "a" },
          ],
        }),
      }),
    );

    expect(unitsSurface.render("slot", { columns: 2, rows: 1 })).toMatchObject({
      error: {
        code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        received: ["custom surface text units=2"],
      },
      ok: false,
    });
    expect(bytesSurface.render("slot", { columns: 2, rows: 1 })).toMatchObject({
      error: {
        code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        received: ["custom surface text bytes=3"],
      },
      ok: false,
    });
  });

  it("preserves semantic failures for native admission", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "native semantic checks",
        limits: { maxRuns: 2 },
        protocol: "demo.native-semantic-checks",
        render: () => ({
          runs: [
            {
              column: 0,
              row: 0,
              semanticOwner: "not a native owner",
              style: { attributes: ["bold"] },
              text: "a",
            },
            { column: 1, row: 0, text: "b" },
          ],
        }),
      }),
    );

    const options: Parameters<typeof surface.render>[1] = { columns: 20, rows: 1 };
    Reflect.set(options, "profile", "unsupported-profile");
    expect(surface.render("slot", options)).toMatchObject({
      ok: true,
      value: { kind: "custom-surface-render" },
    });
  });

  it("rejects values that cannot serialize to native integer fields", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "representability",
        protocol: "demo.representability",
        render: () => ({ runs: [] }),
      }),
    );

    expect(
      surface.render("slot", { columns: 20, origin: { column: 3_000_000_000, row: 0 }, rows: 1 }),
    ).toMatchObject({ error: { code: "SYTUI_BOUNDARY_UNSAFE_NUMBER" }, ok: false });
    expect(surface.render("slot", { columns: 4_294_967_296, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_UNSAFE_NUMBER" },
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
      }),
    );

    const first = surface.dispose();
    const second = surface.dispose();
    expect(first).toBe(second);
    expect(disposed).toBe(1);
    expect(surface.disposed).toBe(true);

    const fallbackResult = surface.render("slot", { columns: 4, rows: 1 });
    const fallback = requireRenderedSnapshot(fallbackResult);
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
      }),
    );
    bounded.dispose();
    expect(bounded.render("slot", { columns: 2, rows: 1 })).toMatchObject({
      ok: true,
      value: { fallbackReason: "disposed", status: "fallback" },
    });
  });

  it("captures data options once and ignores later option and callback mutations", () => {
    let firstRenderCalls = 0;
    let secondRenderCalls = 0;
    let firstDisposeCalls = 0;
    let secondDisposeCalls = 0;
    const firstRender = () => {
      firstRenderCalls += 1;
      return { runs: [{ column: 0, row: 0, text: "first" }] };
    };
    const secondRender = () => {
      secondRenderCalls += 1;
      return { runs: [{ column: 0, row: 0, text: "second" }] };
    };
    const firstDispose = () => {
      firstDisposeCalls += 1;
    };
    const secondDispose = () => {
      secondDisposeCalls += 1;
    };
    const options = {
      alt: "captured fallback",
      limits: { maxCells: 1 },
      onDispose: firstDispose,
      protocol: "demo.captured",
      render: firstRender,
    };
    const surface = requireSurface(createCustomSurface(options));

    options.alt = "mutated fallback";
    options.limits.maxCells = 2;
    options.onDispose = secondDispose;
    options.protocol = "demo.mutated";
    options.render = secondRender;

    const descriptor = requireDescriptor(surface.render("slot", { columns: 1, rows: 1 }));
    expect(descriptor).toMatchObject({
      alt: "captured fallback",
      content: { runs: [{ text: "first" }] },
      limits: { maxCells: 1 },
      protocol: "demo.captured",
    });
    expect(firstRenderCalls).toBe(1);
    expect(secondRenderCalls).toBe(0);

    expect(surface.dispose()).toMatchObject({ ok: true, value: { callbackInvoked: true } });
    expect(firstDisposeCalls).toBe(1);
    expect(secondDisposeCalls).toBe(0);
    expect(surface.fallback({ columns: 1, rows: 1 })).toMatchObject({
      ok: true,
      value: { alt: "captured fallback" },
    });
  });

  it("rejects accessor options without invoking a getter", () => {
    let reads = 0;
    const render = emptyCustomSurfaceRender;
    const getterResults = [
      () => render,
      () => {
        throw new Error("second getter read");
      },
    ];
    const options = {
      alt: "accessor fallback",
      protocol: "demo.accessor",
      render,
    };
    Object.defineProperty(options, "render", {
      configurable: true,
      enumerable: true,
      get: () => {
        reads += 1;
        return getterResults.shift()?.();
      },
    });

    expect(createCustomSurface(options)).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
    expect(reads).toBe(0);
  });

  it("uses captured primordials while admitting and disposing a surface", () => {
    const freeze = Object.freeze;
    const defineProperty = Object.defineProperty;
    const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
    const getOwnPropertyDescriptors = Object.getOwnPropertyDescriptors;
    const isSafeInteger = Number.isSafeInteger;
    const getPrototypeOf = Reflect.getPrototypeOf;
    let surfaceFrozen = false;
    let disposalResult: ReturnType<CustomSurface<"slot">["dispose"]> | undefined;
    try {
      Object.freeze = () => {
        throw new Error("poisoned freeze");
      };
      Object.defineProperty = () => {
        throw new Error("poisoned defineProperty");
      };
      Object.getOwnPropertyDescriptor = () => {
        throw new Error("poisoned getOwnPropertyDescriptor");
      };
      Object.getOwnPropertyDescriptors = () => {
        throw new Error("poisoned getOwnPropertyDescriptors");
      };
      Number.isSafeInteger = () => false;
      Reflect.getPrototypeOf = () => {
        throw new Error("poisoned getPrototypeOf");
      };

      const surface = requireSurface(
        createCustomSurface({
          alt: "poison-safe fallback",
          limits: { maxCells: 1 },
          protocol: "demo.poison-safe",
          render: () => ({ runs: [] }),
        }),
      );
      surfaceFrozen = Object.isFrozen(surface);
      disposalResult = surface.dispose();
    } finally {
      Object.freeze = freeze;
      Object.defineProperty = defineProperty;
      Object.getOwnPropertyDescriptor = getOwnPropertyDescriptor;
      Object.getOwnPropertyDescriptors = getOwnPropertyDescriptors;
      Number.isSafeInteger = isSafeInteger;
      Reflect.getPrototypeOf = getPrototypeOf;
    }
    expect(surfaceFrozen).toBe(true);
    expect(disposalResult).toMatchObject({ ok: true });
  });

  it("caches a disposal failure without invoking a throwing callback again", () => {
    let calls = 0;
    const surface = requireSurface(
      createCustomSurface({
        alt: "throwing disposal",
        onDispose: () => {
          calls += 1;
          throw new Error("dispose failed");
        },
        protocol: "demo.throwing-disposal",
        render: () => ({ runs: [] }),
      }),
    );

    const first = surface.dispose();
    const second = surface.dispose();
    expect(first).toBe(second);
    expect(first).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
    expect(calls).toBe(1);
    expect(surface.disposed).toBe(true);
  });

  it("uses an explicit fallback without creating a render descriptor", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "explicit fallback",
        protocol: "demo.explicit",
        render: () => ({ runs: [{ column: 0, row: 0, text: "live" }] }),
      }),
    );

    const fallback = requireSnapshot(surface.fallback({ columns: 20, rows: 1 }));
    expect(fallback).toMatchObject({
      accessibleText: "explicit fallback",
      fallbackReason: "explicit",
      nativeEvidence: null,
      status: "fallback",
    });
  });

  it("rejects serialized rendered snapshots without a native capability", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "fallback",
        protocol: "demo.surface",
        render: () => ({ runs: [{ column: 1, row: 0, text: "X" }] }),
      }),
    );
    const admittedSnapshot = requireSnapshot(
      renderWithNative(surface, "slot", { columns: 6, rows: 1 }, (context) =>
        nativeOutput(context, [], [{ column: 1, row: 0, text: "X", width: 1 }]),
      ),
    );
    const snapshot = structuredClone(admittedSnapshot);

    expect(() =>
      admitCustomSurfaceSnapshot(snapshot, {
        alt: "fallback",
        protocol: "demo.surface",
      }),
    ).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(() =>
      admitCustomSurfaceSnapshot(snapshot, {
        alt: "fallback",
        protocol: "other.surface",
      }),
    ).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");

    let forgedCalls = 0;
    const forgedCapability = Object.freeze(() => {
      forgedCalls += 1;
      return true;
    });
    const forgedToken = Object.freeze({});
    expect(() =>
      admitCustomSurfaceSnapshot(
        snapshot,
        { alt: "fallback", protocol: "demo.surface" },
        forgedCapability,
        forgedToken,
      ),
    ).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(forgedCalls).toBe(0);
  });

  it("rejects accessor-backed snapshots before traversing hostile content", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "fallback",
        protocol: "demo.surface",
        render: () => ({ runs: [{ column: 0, row: 0, text: "safe" }] }),
      }),
    );
    const snapshot = requireSnapshot(
      renderWithNative(surface, "slot", { columns: 6, rows: 1 }, (context) =>
        nativeOutput(context, [], [{ column: 0, row: 0, text: "safe", width: 4 }]),
      ),
    );
    const hostile = { ...snapshot };
    Object.defineProperty(hostile, "runs", {
      enumerable: true,
      get: () => snapshot.runs,
    });

    expect(() =>
      admitCustomSurfaceSnapshot(hostile, {
        alt: "fallback",
        protocol: "demo.surface",
      }),
    ).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
  });
});
