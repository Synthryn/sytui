import { describe, expect, it } from "vitest";

import {
  createCustomPaintRegistry,
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNodeInput,
} from "../src/index.ts";

const color = Object.freeze({ red: 1, green: 2, blue: 3 });
const fallback = Object.freeze({ kind: "cell" as const, cell: { kind: "solid" as const, color } });
const nodeInput: CustomPaintNodeInput = {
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
  revision: CURRENT_CUSTOM_PAINT_REVISION,
};

function nativeNode(): Record<string, unknown> {
  return {
    bounds: nodeInput.bounds,
    clip: nodeInput.clip,
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    damage: nodeInput.damage,
    fallback,
    id: nodeInput.id,
    payload: nodeInput.payload,
    payloadKind: "path",
    registered: true,
    requiredCapability: null,
    revision: CURRENT_CUSTOM_PAINT_REVISION,
    semantics: nodeInput.semantics,
    usage: { payloadBytes: 70, pathCommands: 2, semanticBytes: 11, textBytes: 0 },
    visibleBounds: nodeInput.clip,
  };
}

describe("custom PaintIR facade", () => {
  it("forwards typed declarations and returns canonical native evidence", () => {
    const requests: CustomPaintNodeInput[] = [];
    const adapter: CustomPaintNativeRegistryAdapter = {
      instantiate: (request) => {
        requests.push(request);
        return nativeNode();
      },
      node: (request) => {
        requests.push(request);
        return nativeNode();
      },
      register: (request) => ({
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback,
        id: request.id,
        payload: request.payload,
        revision: request.revision,
      }),
    };
    const registry = createCustomPaintRegistry(adapter);
    const registered = registry.register({
      fallback,
      id: nodeInput.id,
      payload: "path",
      revision: CURRENT_CUSTOM_PAINT_REVISION,
    });
    expect(registered).toMatchObject({ ok: true, value: { revision: "0.1" } });

    const result = registry.instantiate(nodeInput);
    expect(result).toMatchObject({
      ok: true,
      value: {
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback,
        id: nodeInput.id,
        kind: "custom-paint",
        payloadKind: "path",
        registered: true,
        visibleBounds: nodeInput.clip,
      },
    });
    expect(requests[0]?.revision).toBe(CURRENT_CUSTOM_PAINT_REVISION);
  });

  it("turns native rejection and forged evidence into closed contract failures", () => {
    const rejecting = createCustomPaintRegistry({
      instantiate: () => {
        throw new Error("custom paint payload exceeds maximum");
      },
      node: () => nativeNode(),
      register: () => ({
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback,
        id: nodeInput.id,
        payload: "path",
        revision: CURRENT_CUSTOM_PAINT_REVISION,
      }),
    });
    const rejected = rejecting.instantiate(nodeInput);
    expect(rejected).toMatchObject({ ok: false, error: { class: "resource-limit" } });

    const forged = createCustomPaintRegistry({
      instantiate: () => ({ ...nativeNode(), registered: false }),
      node: () => nativeNode(),
      register: () => ({
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback,
        id: nodeInput.id,
        payload: "path",
        revision: CURRENT_CUSTOM_PAINT_REVISION,
      }),
    });
    expect(forged.instantiate(nodeInput)).toMatchObject({ ok: false });

    const staleRegistration = createCustomPaintRegistry({
      instantiate: () => nativeNode(),
      node: () => nativeNode(),
      register: (request) => ({
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback,
        id: `${request.id}.stale`,
        payload: request.payload,
        revision: request.revision,
      }),
    });
    expect(
      staleRegistration.register({
        fallback,
        id: nodeInput.id,
        payload: "path",
        revision: CURRENT_CUSTOM_PAINT_REVISION,
      }),
    ).toMatchObject({ ok: false });

    const mismatchedFallback = createCustomPaintRegistry({
      instantiate: () => nativeNode(),
      node: () => nativeNode(),
      register: (request) => ({
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback: {
          cell: { color: { blue: 9, green: 9, red: 9 }, kind: "solid" },
          kind: "cell",
        },
        id: request.id,
        payload: request.payload,
        revision: request.revision,
      }),
    });
    expect(
      mismatchedFallback.register({
        fallback,
        id: nodeInput.id,
        payload: "path",
        revision: CURRENT_CUSTOM_PAINT_REVISION,
      }),
    ).toMatchObject({ ok: false });
  });

  it("rejects oversized text and path arrays before invoking the native adapter", () => {
    let calls = 0;
    const adapter: CustomPaintNativeRegistryAdapter = {
      instantiate: () => {
        calls += 1;
        return nativeNode();
      },
      node: () => {
        calls += 1;
        return nativeNode();
      },
      register: () => nativeNode(),
    };
    const registry = createCustomPaintRegistry(adapter);
    const oversizedPath = registry.instantiate({
      ...nodeInput,
      payload: {
        commands: Array.from({ length: 4_097 }, () => ({
          kind: "line-to" as const,
          point: { x: 0, y: 0 },
        })),
        fill: color,
        kind: "path",
      },
    });
    expect(oversizedPath).toMatchObject({ ok: false, error: { class: "resource-limit" } });

    const oversizedText = registry.instantiate({
      ...nodeInput,
      payload: { kind: "text", text: "界".repeat(1_366) },
    });
    expect(oversizedText).toMatchObject({ ok: false, error: { class: "resource-limit" } });
    expect(calls).toBe(0);
  });
});
