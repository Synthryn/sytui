import { describe, expect, it } from "vitest";

import { createNativeCustomPaintRegistry } from "../src/index.ts";
import type { CustomPaintNodeInput, CustomPaintRegistry } from "@sytui/core";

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
});
