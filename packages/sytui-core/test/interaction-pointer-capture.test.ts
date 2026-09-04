import { describe, expect, it } from "vitest";

import { EventDispatcher, type InteractionTarget } from "../src/interaction-events.ts";
import { HitTester, PointerRouter } from "../src/interaction-pointer.ts";

function target(nodeId: bigint): InteractionTarget {
  return {
    nodeId,
    parentId: null,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled: false,
  };
}

function region(targetId: bigint, visible = true) {
  return {
    targetId,
    ownerId: targetId,
    rect: { column: 0, row: 0, width: 2, height: 1 },
    layer: "content" as const,
    paintOrder: 0,
    visible,
    pointerEvents: "auto" as const,
  };
}

describe("pointer capture eligibility", () => {
  it("rejects targets without a visible current hit region", () => {
    const hitTester = new HitTester();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(target(1n)).ok).toBe(true);
    expect(dispatcher.registerTarget(target(2n)).ok).toBe(true);
    expect(hitTester.replace([region(1n)])).toMatchObject({ ok: true });
    const router = new PointerRouter(hitTester, dispatcher);
    expect(
      router.press({
        kind: "pointer",
        pointerId: 1,
        phase: "press",
        column: 0,
        row: 0,
        gesture: "drag",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(router.capture(1, 2n)).toMatchObject({
      ok: false,
      error: { code: "interaction-pointer-invalid" },
    });

    expect(hitTester.replace([region(1n, false)])).toMatchObject({ ok: true });
    expect(router.capture(1, 1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-pointer-invalid" },
    });
  });
});
