import { afterEach, describe, expect, it } from "vitest";
import * as nativeInternals from "../src/native.ts";

import {
  createCustomSurface,
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
} from "@sytui/core";
import {
  admitNativeCustomSurfaceReceipt,
  createNativeSession,
  nativeCustomSurfaceRequest,
  renderNativeCustomSurface,
  type NativeSessionHandle,
} from "../src/index.ts";

const sessions: NativeSessionHandle[] = [];

function createSession(): NativeSessionHandle {
  const value = createNativeSession();
  sessions.push(value);
  return value;
}

function descriptor(protocol: string, text: string): CustomSurfaceRenderDescriptor {
  const created = createCustomSurface({
    alt: `${protocol} fallback`,
    protocol,
    render: () => ({ runs: [{ column: 18, row: 0, text }] }),
  });
  if (!created.ok) throw new Error(created.error.code);
  const rendered = created.value.render("slot", {
    columns: 20,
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
  const render = sessionValue.renderCustomSurface;
  if (render === undefined) throw new Error("native custom surface renderer is unavailable");
  return render;
}

describe("native custom surface receipts", () => {
  afterEach(() => {
    for (const value of sessions.splice(0)) value.dispose();
  });

  it("keeps receipt authority inside the loaded session adapter", () => {
    expect("issueNativeCustomSurfaceReceipt" in nativeInternals).toBe(false);
    expect("takeNativeCustomSurfaceReceipt" in nativeInternals).toBe(false);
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
          descriptor(`demo.native-${_case.replaceAll(" ", "-")}`, input),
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
