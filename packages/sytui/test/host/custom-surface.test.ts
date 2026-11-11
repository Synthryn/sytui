import { afterEach, describe, expect, it } from "vitest";
import * as nativeInternals from "../../src/host/native.ts";
import {
  admitNativeCustomSurfaceReceipt,
  nativeCustomSurfaceRequest,
  renderNativeCustomSurface,
} from "../../src/host/custom-surface.ts";
import {
  nativeCustomSurfaceSession,
  type NativeCustomSurfaceRenderRequest,
} from "../../src/host/native-custom-surface-private.ts";

import {
  createCustomSurface,
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
} from "../../src/core/index.ts";
import { createNativeSession, type NativeSessionHandle } from "../../src/host/index.ts";
import { validateNativeCustomSurfaceOutput } from "../../src/host/native-custom-surface-output-validation.ts";
import { validateNativeCustomSurfaceRequest } from "../../src/host/native-custom-surface-validation.ts";

const sessions: NativeSessionHandle[] = [];

function createSession(): NativeSessionHandle {
  const value = createNativeSession();
  sessions.push(value);
  return value;
}

function descriptor(
  protocol: string,
  text: string,
  options: Readonly<{ readonly column?: number; readonly columns?: number }> = {},
): CustomSurfaceRenderDescriptor {
  const column = options.column ?? 18;
  const columns = options.columns ?? 20;
  const created = createCustomSurface({
    alt: `${protocol} fallback`,
    protocol,
    render: () => ({ runs: [{ column, row: 0, text }] }),
  });
  if (!created.ok) throw new Error(created.error.code);
  const rendered = created.value.render("slot", {
    columns,
    profile: "sytui-unicode-17-cjk-wide-v1",
    rows: 1,
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  if (rendered.value.kind !== "custom-surface-render") {
    throw new Error("expected custom surface render descriptor");
  }
  return rendered.value;
}

function requireSnapshot(
  result: ReturnType<typeof renderNativeCustomSurface>,
): CustomSurfaceSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nativeRenderer(sessionValue: NativeSessionHandle) {
  const adapter = nativeCustomSurfaceSession(sessionValue);
  if (adapter === undefined) throw new Error("native custom surface renderer is unavailable");
  return adapter.render;
}

function nativeValidationRequest(
  style: Readonly<{ readonly foreground?: string; readonly background?: string }>,
): NativeCustomSurfaceRenderRequest {
  return {
    alt: "native validation",
    cells: [
      {
        column: 0,
        row: 0,
        style: { ...style, attributes: [] },
        text: "x",
        textUtf16: [120],
      },
    ],
    clip: { column: 0, height: 1, row: 0, width: 20 },
    columns: 20,
    limits: {
      maxCells: 65_536,
      maxOutputSpans: 65_536,
      maxRuns: 4_096,
      maxTextBytes: 4_194_304,
      maxTextUnits: 1_000_000,
    },
    origin: { column: 0, row: 0 },
    profile: "sytui-unicode-17-narrow-v1",
    protocol: "demo.native-validation",
    rows: 1,
    runs: [],
  };
}

function nativeValidationOutput(
  request: NativeCustomSurfaceRenderRequest,
  style: Readonly<{ readonly foreground?: string; readonly background?: string }>,
): Readonly<Record<string, unknown>> {
  const entry = { column: 0, row: 0, style: { ...style, attributes: [] }, text: "x", width: 1 };
  return {
    cells: [entry],
    clipped: false,
    columns: request.columns,
    frameHash: "0",
    malformedTextClusters: 0,
    profile: request.profile,
    rows: request.rows,
    runs: [],
    spans: [{ column: 0, row: 0, text: "x", width: 1 }],
  };
}

function invalidNativeValidationArtifact(message: string, artifactPath: string): Error {
  return new Error(`invalid native validation artifact: ${message} (${artifactPath})`);
}

describe("native custom surface receipts", () => {
  afterEach(() => {
    for (const value of sessions.splice(0)) value.dispose();
  });

  it("keeps receipt authority inside the loaded session adapter", () => {
    expect("issueNativeCustomSurfaceReceipt" in nativeInternals).toBe(false);
    expect("takeNativeCustomSurfaceReceipt" in nativeInternals).toBe(false);
  });

  it("requires an authenticated native session for public surface helpers", () => {
    const fakeSession: Pick<NativeSessionHandle, "isDisposed"> = {
      isDisposed: () => false,
    };
    const firstDescriptor = descriptor("demo.native-fake", "x");

    expect(nativeInternals.isLoadedNativeSession(fakeSession)).toBe(false);
    expect(() => renderNativeCustomSurface(fakeSession, firstDescriptor)).toThrowError(
      /loaded native binding/u,
    );
    expect(() =>
      admitNativeCustomSurfaceReceipt(fakeSession, firstDescriptor, () => undefined),
    ).toThrowError(/loaded native binding/u);
  });

  it("keeps native custom-surface helpers and raw rendering out of the host entrypoint", async () => {
    const host = await import("../../src/host/index.ts");

    expect("admitNativeCustomSurfaceReceipt" in host).toBe(false);
    expect("nativeCustomSurfaceRequest" in host).toBe(false);
    expect("renderNativeCustomSurface" in host).toBe(false);
    expect("renderCustomSurface" in host).toBe(false);
  });

  it("authenticates handles issued by the native loader", () => {
    const nativeSession = createSession();

    expect(nativeInternals.isLoadedNativeSession(nativeSession)).toBe(true);
    expect(nativeInternals.isLoadedNativeSession({ ...nativeSession })).toBe(false);
    expect("renderCustomSurface" in nativeSession).toBe(false);
  });

  it("requires a core-issued descriptor identity before crossing the native seam", () => {
    const forged = {
      ...descriptor("demo.native-forged", "x"),
      [Symbol("sytui.nativeCustomSurfaceAdmission")]: {
        admit: () => undefined,
        prepare: () => ({}),
      },
    };

    expect(() => nativeCustomSurfaceRequest(forged)).toThrowError(/loaded core adapter/u);
  });

  it("validates SyTUI color references at request and output boundaries", () => {
    const request = nativeValidationRequest({ foreground: "truecolor:12abef" });
    expect(() =>
      validateNativeCustomSurfaceRequest(request, "native-test", invalidNativeValidationArtifact),
    ).not.toThrow();
    expect(() =>
      validateNativeCustomSurfaceOutput(
        nativeValidationOutput(request, { background: "#123456" }),
        request,
        "native-test",
        invalidNativeValidationArtifact,
      ),
    ).not.toThrow();

    const invalidRequest = nativeValidationRequest({ foreground: "ansi256:256" });
    expect(() =>
      validateNativeCustomSurfaceRequest(
        invalidRequest,
        "native-test",
        invalidNativeValidationArtifact,
      ),
    ).not.toThrow();
    expect(() =>
      validateNativeCustomSurfaceOutput(
        nativeValidationOutput(request, { background: "truecolor:not-hex" }),
        request,
        "native-test",
        invalidNativeValidationArtifact,
      ),
    ).toThrowError(/supported color reference/u);
  });

  it("leaves native semantic admission to Rust", () => {
    const base = nativeValidationRequest({});
    const request: NativeCustomSurfaceRenderRequest = {
      ...base,
      limits: { ...base.limits, maxRuns: 1 },
      profile: "unsupported-profile",
      runs: [
        { column: 0, row: 0, text: "a", textUtf16: [97], wrap: false },
        { column: 1, row: 0, text: "b", textUtf16: [98], wrap: false },
      ],
    };

    expect(() =>
      validateNativeCustomSurfaceRequest(request, "native-test", invalidNativeValidationArtifact),
    ).not.toThrow();
  });

  it("rejects JS integers that cannot cross native i32/u32 fields", () => {
    const origin = nativeValidationRequest({});
    expect(() =>
      validateNativeCustomSurfaceRequest(
        { ...origin, origin: { column: 3_000_000_000, row: 0 } },
        "native-test",
        invalidNativeValidationArtifact,
      ),
    ).toThrowError(/bounded coordinate/u);
    expect(() =>
      validateNativeCustomSurfaceRequest(
        { ...origin, columns: 4_294_967_296 },
        "native-test",
        invalidNativeValidationArtifact,
      ),
    ).toThrowError(/bounded integer/u);
  });

  it("bounds aggregate retained native custom surface metadata", () => {
    const rows = 8_193;
    const request: NativeCustomSurfaceRenderRequest = {
      ...nativeValidationRequest({}),
      clip: { column: 0, height: rows, row: 0, width: 1 },
      limits: {
        maxCells: rows,
        maxOutputSpans: rows,
        maxRuns: 1,
        maxTextBytes: 100_000,
        maxTextUnits: 100_000,
      },
      rows,
    };
    const color = "a".repeat(128);
    const cells = Array.from({ length: rows }, (_, row) => ({
      column: 0,
      row,
      style: { attributes: [], foreground: color },
      text: "x",
      width: 1,
    }));
    const spans = cells.map(({ column, row, text, width }) => ({ column, row, text, width }));

    expect(() =>
      validateNativeCustomSurfaceOutput(
        {
          cells,
          clipped: false,
          columns: request.columns,
          frameHash: "0",
          malformedTextClusters: 0,
          profile: request.profile,
          rows,
          runs: [],
          spans,
        },
        request,
        "native-test",
        invalidNativeValidationArtifact,
      ),
    ).toThrowError(/retained metadata/u);
  });

  it("uses native Unicode measurement at the edge of a 20-column viewport", () => {
    const nativeSession = createSession();
    const snapshot = requireSnapshot(
      renderNativeCustomSurface(nativeSession, descriptor("demo.native-edge", "·")),
    );

    expect(snapshot.runs).toEqual([
      expect.objectContaining({ column: 18, row: 0, text: "·", width: 2 }),
    ]);
    expect(snapshot.nativeEvidence).toMatchObject({
      columns: 20,
      profile: "sytui-unicode-17-cjk-wide-v1",
      rows: 1,
    });
    expect(snapshot.nativeEvidence).not.toHaveProperty("authority");
  });

  it.each([
    ["lone high surrogate", "\ud800", "�", 1],
    ["lone low surrogate", "\udc00", "�", 1],
    ["valid surrogate pair", "\ud83d\ude00", "😀", 0],
    ["mixed malformed text", "A\ud800B", "A�B", 1],
  ] as const)(
    "preserves %s diagnostics across the native session",
    (_case, input, output, malformed) => {
      const nativeSession = createSession();
      const snapshot = requireSnapshot(
        renderNativeCustomSurface(
          nativeSession,
          descriptor(`demo.native-${_case.replaceAll(" ", "-")}`, input, {
            column: 0,
          }),
        ),
      );

      expect(snapshot.runs.map((run) => run.text).join("")).toBe(output);
      expect(snapshot.malformedTextClusters).toBe(malformed);
    },
  );

  it("rejects forged, swapped, replayed, and cross-session receipts", () => {
    const firstSession = createSession();
    const secondSession = createSession();
    const firstDescriptor = descriptor("demo.native-first", "·");
    const secondDescriptor = descriptor("demo.native-second", "界");
    const renderFirst = nativeRenderer(firstSession);

    const forged = { kind: "native-custom-surface-receipt" };
    expect("authority" in forged).toBe(false);
    expect(() =>
      admitNativeCustomSurfaceReceipt(firstSession, firstDescriptor, forged),
    ).toThrowError(/invalid shape/u);

    const swapped = renderFirst(nativeCustomSurfaceRequest(firstDescriptor));
    expect(typeof swapped).toBe("function");
    expect(JSON.stringify(swapped)).toBeUndefined();
    expect(() => structuredClone(swapped)).toThrowError(/could not be cloned/u);
    expect(() =>
      admitNativeCustomSurfaceReceipt(firstSession, secondDescriptor, swapped),
    ).toThrowError(/different render descriptor/u);
    expect(admitNativeCustomSurfaceReceipt(firstSession, firstDescriptor, swapped)).toMatchObject({
      ok: true,
    });

    const sameVisualDescriptor = descriptor("demo.native-same-visual", "·");
    const sameVisual = renderFirst(nativeCustomSurfaceRequest(firstDescriptor));
    expect(() =>
      admitNativeCustomSurfaceReceipt(firstSession, sameVisualDescriptor, sameVisual),
    ).toThrowError(/different render descriptor/u);
    expect(
      admitNativeCustomSurfaceReceipt(firstSession, firstDescriptor, sameVisual),
    ).toMatchObject({
      ok: true,
    });

    const crossSession = renderFirst(nativeCustomSurfaceRequest(firstDescriptor));
    expect(() =>
      admitNativeCustomSurfaceReceipt(secondSession, firstDescriptor, crossSession),
    ).toThrowError(/different native session/u);
    expect(
      admitNativeCustomSurfaceReceipt(firstSession, firstDescriptor, crossSession),
    ).toMatchObject({
      ok: true,
    });

    const replayed = renderFirst(nativeCustomSurfaceRequest(firstDescriptor));
    expect(admitNativeCustomSurfaceReceipt(firstSession, firstDescriptor, replayed)).toMatchObject({
      ok: true,
    });
    expect(() =>
      admitNativeCustomSurfaceReceipt(firstSession, firstDescriptor, replayed),
    ).toThrowError(/not issued by the loaded native session/u);
  });
});
