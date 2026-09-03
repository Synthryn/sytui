import { describe, expect, it } from "vitest";

import {
  commitNativeCustomPaint,
  createNativeCustomPaintRegistry,
  createNativeSession,
  loadNativeBinding,
  type NativeCustomPaintMutationRequest,
  type NativeCommitContext,
  type NativeSessionHandle,
} from "../src/index.ts";
import type { CustomPaintNodeInput, CustomPaintRegistry } from "@sytui/core";
import type {
  NativeCustomPaintNodeRequest,
  NativeCustomPaintRegistrationInput,
} from "../src/native-custom-paint-private.ts";

const color = Object.freeze({ red: 1, green: 2, blue: 3 });

const pathNode: CustomPaintNodeInput = {
  bounds: { height: 4, width: 8, x: 0, y: 0 },
  clip: { height: 2, width: 4, x: 2, y: 1 },
  damage: { height: 4, width: 8, x: 0, y: 0 },
  id: "charts.sparkline",
  payload: {
    commands: [
      { kind: "move-to", point: { x: 0, y: 1 } },
      { kind: "line-to", point: { x: 4, y: 0 } },
    ],
    fill: color,
    kind: "path",
  },
  semantics: { label: "sparkline", role: "graphic", value: "42" },
  revision: "0.1",
};

function createRegistry(): CustomPaintRegistry {
  return createNativeCustomPaintRegistry({ runtimeVersion: "22.0.0" });
}

function registerPath(registry: CustomPaintRegistry): void {
  const result = registry.register({
    fallback: { cell: { color, kind: "solid" }, kind: "cell" },
    id: pathNode.id,
    payload: "path",
    revision: pathNode.revision,
  });
  if (!result.ok) throw new Error(result.error.code);
}

function createRawRegistry() {
  const constructor = loadNativeBinding({ runtimeVersion: "22.0.0" }).NativeCustomPaintRegistry;
  if (constructor === undefined) throw new Error("native custom PaintIR registry is unavailable");
  return new constructor();
}

function rootBatch(transaction: number): Uint8Array {
  const bytes = new Uint8Array(10 + 1 + 24 + 1 + 8);
  bytes.set([83, 89, 84, 77, 0, 0, 4, 0, 2, 0]);
  bytes[10] = 1;
  const root = new DataView(bytes.buffer);
  root.setBigUint64(11, 1n, true);
  root.setBigUint64(19, 1n, true);
  root.setBigUint64(27, 1n, true);
  bytes[35] = 7;
  root.setBigUint64(36, BigInt(transaction), true);
  return bytes;
}

function waitForCommit(session: NativeSessionHandle, transaction: string): void {
  if (session.waitForCommit?.(transaction) !== true) {
    throw new Error(`native commit ${transaction} did not become ready`);
  }
  session.drainEvents(1);
}

function customPaintMutation(
  transaction: number,
  value: NativeCustomPaintMutationRequest["value"],
  context: NativeCommitContext = mutationContext,
): NativeCustomPaintMutationRequest {
  return {
    generation: "1",
    node: "1",
    session: "1",
    transaction: String(transaction),
    context,
    value,
  };
}

function changingValue(reads: number, first: string, second: string): string {
  return reads <= 1 ? first : second;
}

function changingPaintKind(reads: number): "solid" | "text" {
  return reads <= 1 ? "solid" : "text";
}

const mutationContext: NativeCommitContext = Object.freeze({
  capabilitySnapshot: Object.freeze({ routeGeneration: "1", evidence: [] }),
  columns: 80,
  frame: "frame-2",
  modes: Object.freeze({
    alternateScreen: true,
    bracketedPaste: true,
    cursor: true,
    mouse: true,
  }),
  noColor: false,
  overlays: [],
  profile: Object.freeze({ kind: "plain" as const }),
  rootEpoch: "2",
  sceneRevision: "2",
  sessionGeneration: "2",
  rows: 24,
  targetBindings: [],
  unicodeProfile: "sytui-unicode-17-narrow-v1",
});

const mutationValue = Object.freeze({
  bounds: Object.freeze({ height: 2, width: 4, x: 0, y: 0 }),
  damage: Object.freeze({ height: 2, width: 4, x: 0, y: 0 }),
  fallback: Object.freeze({
    cell: Object.freeze({ color, kind: "solid" as const }),
    kind: "cell" as const,
  }),
  id: "charts.scene",
  payload: Object.freeze({ color, kind: "solid" as const }),
  revision: "0.1",
  semantics: Object.freeze({ label: "scene", role: "graphic" as const }),
});

describe("native custom PaintIR registry", () => {
  it("returns deterministic registration, node, semantic, and cell-fallback evidence", () => {
    const registry = createRegistry();
    registerPath(registry);

    const result = registry.node(pathNode);
    expect(result).toMatchObject({
      ok: true,
      value: {
        bounds: pathNode.bounds,
        clip: pathNode.clip,
        contractId: "sytui.custom-paint",
        damage: pathNode.damage,
        fallback: { kind: "cell" },
        id: pathNode.id,
        kind: "custom-paint",
        payloadKind: "path",
        registered: true,
        semantics: pathNode.semantics,
        visibleBounds: pathNode.clip,
      },
    });
  });

  it("rejects invalid revision, identity, payload, bounds, and capability at native admission", () => {
    const registry = createRegistry();
    expect(
      registry.register({ id: "charts.future", payload: "path", revision: "0.2" }),
    ).toMatchObject({ ok: false });
    expect(
      registry.register({ id: "bad identity!", payload: "path", revision: "0.1" }),
    ).toMatchObject({ ok: false });
    const unsupportedFallback = { capability: "kitty" as const, kind: "unsupported" as const };
    Object.defineProperty(unsupportedFallback, "capability", { value: "sixel" });
    expect(
      registry.register({
        fallback: unsupportedFallback,
        id: "charts.unsupported",
        payload: "path",
        revision: "0.1",
      }),
    ).toMatchObject({ ok: false });

    registerPath(registry);
    expect(
      registry.instantiate({
        ...pathNode,
        payload: { kind: "text", text: "wrong schema" },
      }),
    ).toMatchObject({ ok: false });
    expect(
      registry.instantiate({
        ...pathNode,
        bounds: { ...pathNode.bounds, height: 0, width: 0 },
      }),
    ).toMatchObject({ ok: false });
  });

  it("preserves explicit capability fallback evidence without inventing cell output", () => {
    const registry = createRegistry();
    const registered = registry.register({
      fallback: { capability: "kitty", kind: "unsupported" },
      id: "charts.graphics",
      payload: "solid",
      revision: "0.1",
    });
    expect(registered).toMatchObject({ ok: true });
    const result = registry.instantiate({
      bounds: { height: 2, width: 2, x: 0, y: 0 },
      damage: { height: 2, width: 2, x: 0, y: 0 },
      id: "charts.graphics",
      payload: { color, kind: "solid" },
      revision: "0.1",
      semantics: { label: "graphic", role: "image" },
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        fallback: { capability: "kitty", kind: "unsupported" },
        requiredCapability: "kitty",
      },
    });
  });

  it("preflights hostile native arrays and strings before typed materialization", () => {
    const registry = createRawRegistry();
    const request: NativeCustomPaintNodeRequest = {
      bounds: { height: 4, width: 8, x: 0, y: 0 },
      damage: { height: 4, width: 8, x: 0, y: 0 },
      id: "charts.untrusted",
      payload: {
        commands: Array.from({ length: 4_097 }, () => ({
          kind: "line-to" as const,
          point: { x: 0, y: 0 },
        })),
        fill: color,
        kind: "path",
      },
      revision: "0.1",
      semantics: { label: "untrusted", role: "graphic" },
    };
    expect(() => registry.node(request)).toThrow(/maximum|invalid input/u);

    expect(() =>
      registry.node({
        ...request,
        payload: { kind: "text", text: "x".repeat(4_097) },
      }),
    ).toThrow(/maximum|invalid input/u);
  });

  it("keeps the exact preflight value when nested accessors change", () => {
    const registry = createRawRegistry();
    let idReads = 0;
    const registration: NativeCustomPaintRegistrationInput = {
      fallback: { cell: { color, kind: "solid" as const }, kind: "cell" as const },
      id: "charts.accessor",
      payload: "solid",
      revision: "0.1",
    };
    Object.defineProperty(registration, "id", {
      enumerable: true,
      get: () => {
        idReads += 1;
        return changingValue(idReads, "charts.accessor", "charts.changed");
      },
    });
    expect(registry.register(registration)).toMatchObject({ id: "charts.accessor" });
    expect(idReads).toBe(1);

    let kindReads = 0;
    const payload = {
      color,
      get kind(): string {
        kindReads += 1;
        return changingValue(kindReads, "solid", "text");
      },
    };
    const result = registry.node({
      bounds: { height: 2, width: 4, x: 0, y: 0 },
      damage: { height: 2, width: 4, x: 0, y: 0 },
      id: "charts.accessor",
      payload,
      revision: "0.1",
      semantics: { label: "accessor", role: "graphic" },
    });
    expect(result).toMatchObject({ id: "charts.accessor" });
    expect(kindReads).toBe(1);
  });

  it("submits session-owned attach, replacement, and removal mutations", () => {
    const session = createNativeSession({ headless: true, runtimeVersion: "22.0.0" });
    try {
      session.commit(rootBatch(1));
      waitForCommit(session, "1");

      const attached = commitNativeCustomPaint(session, customPaintMutation(2, mutationValue));
      expect(attached).toMatchObject({
        accepted: true,
        kind: "custom-paint-mutation",
        transaction: "2",
      });
      expect(Object.isFrozen(attached)).toBe(true);
      waitForCommit(session, "2");
      expect(session.lastAppliedCommit?.()).toMatchObject({
        columns: mutationContext.columns,
        frame: mutationContext.frame,
        rootEpoch: mutationContext.rootEpoch,
        rows: mutationContext.rows,
        sceneRevision: mutationContext.sceneRevision,
        sessionGeneration: mutationContext.sessionGeneration,
      });

      let kindReads = 0;
      const changingPayload = {
        color,
        get kind(): "solid" | "text" {
          kindReads += 1;
          return changingPaintKind(kindReads);
        },
      };
      const changingValueRequest = customPaintMutation(3, {
        ...mutationValue,
        payload: changingPayload,
      });
      expect(commitNativeCustomPaint(session, changingValueRequest)).toMatchObject({
        transaction: "3",
      });
      expect(kindReads).toBe(1);
      waitForCommit(session, "3");

      const replaced = commitNativeCustomPaint(
        session,
        customPaintMutation(4, {
          ...mutationValue,
          payload: { color: { red: 4, green: 5, blue: 6 }, kind: "solid" },
        }),
      );
      expect(replaced.transaction).toBe("4");
      waitForCommit(session, "4");

      const removed = commitNativeCustomPaint(session, customPaintMutation(5, null));
      expect(removed.transaction).toBe("5");
      waitForCommit(session, "5");
    } finally {
      session.dispose();
    }
  });

  it("rejects foreign, oversized, disposed, and unauthenticated mutation requests", () => {
    const session = createNativeSession({ headless: true, runtimeVersion: "22.0.0" });
    const foreignSession = createNativeSession({ headless: true, runtimeVersion: "22.0.0" });
    try {
      session.commit(rootBatch(1));
      waitForCommit(session, "1");
      const request = customPaintMutation(2, null);
      commitNativeCustomPaint(session, request);
      expect(() => commitNativeCustomPaint(foreignSession, request)).toThrow(/different session/u);
      waitForCommit(session, "2");

      const hostile = {
        ...mutationValue,
        payload: {
          commands: Array.from({ length: 4_097 }, () => ({
            kind: "line-to" as const,
            point: { x: 0, y: 0 },
          })),
          fill: color,
          kind: "path" as const,
        },
      };
      expect(() => commitNativeCustomPaint(session, customPaintMutation(3, hostile))).toThrow(
        /maximum|invalid input/u,
      );
    } finally {
      session.dispose();
      foreignSession.dispose();
    }
    expect(() => commitNativeCustomPaint(session, customPaintMutation(4, null))).toThrow(
      /disposed/u,
    );
    expect(() =>
      commitNativeCustomPaint({ isDisposed: () => false }, customPaintMutation(5, null)),
    ).toThrow(/loaded native binding/u);
  });
});
