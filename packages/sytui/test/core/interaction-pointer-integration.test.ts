import { describe, expect, it } from "vitest";

import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { HitTester, PointerRouter } from "../../src/core/interaction-pointer.ts";
import { pointerTarget } from "./interaction-support.ts";

describe("SyTUI pointer interaction integration", () => {
  it("hits a region with parts on them, and what is behind it between them", () => {
    const region = { layer: "content", visible: true, pointerEvents: "auto" } as const;
    const hitTester = new HitTester();
    hitTester.replace([
      {
        ...region,
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 12, height: 2 },
        paintOrder: 0,
      },
      {
        ...region,
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 0, row: 0, width: 12, height: 2 },
        parts: [
          { column: 4, row: 0, width: 8, height: 1 },
          { column: 0, row: 1, width: 4, height: 1 },
        ],
        paintOrder: 1,
      },
    ]);
    const target = (column: number, row: number) => hitTester.hitTest(column, row);
    const [behind, broken] = [{ value: { targetId: 1n } }, { value: { targetId: 2n } }];
    expect(target(3, 0)).toMatchObject(behind);
    expect(target(4, 0)).toMatchObject(broken);
    expect(target(3, 1)).toMatchObject(broken);
    expect(target(4, 1)).toMatchObject(behind);
  });

  it("hits only visible owner spans in final layer/paint order and activates on matching release", () => {
    const hitTester = new HitTester();
    expect(
      hitTester.replace([
        {
          targetId: 1n,
          ownerId: 1n,
          rect: { column: 0, row: 0, width: 8, height: 2 },
          ownerSpan: { column: 0, row: 0, width: 4, height: 1 },
          layer: "content",
          paintOrder: 1,
          visible: true,
          pointerEvents: "auto",
        },
        {
          targetId: 2n,
          ownerId: 2n,
          rect: { column: 0, row: 0, width: 8, height: 2 },
          clipRect: { column: 2, row: 0, width: 4, height: 2 },
          layer: "modal",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(hitTester.hitTest(3, 0)).toMatchObject({
      ok: true,
      value: { targetId: 2n, layer: "modal" },
    });
    expect(hitTester.hitTest(6, 0)).toEqual({ ok: true, value: null });

    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    const router = new PointerRouter(hitTester, dispatcher);
    const press = router.press({
      kind: "pointer",
      pointerId: 1,
      phase: "press",
      column: 3,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(press).toMatchObject({ ok: true, value: { targetId: 2n, activated: false } });
    const releaseAway = router.release({
      kind: "pointer",
      pointerId: 1,
      phase: "release",
      column: 0,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(releaseAway).toMatchObject({ ok: true, value: { activated: false, cancelled: true } });

    expect(dispatcher.addListener(2n, "target", (event) => event.preventDefault()).ok).toBe(true);
    expect(
      router.wheel({
        kind: "wheel",
        pointerId: 2,
        column: 3,
        row: 0,
        deltaColumn: 0,
        deltaRow: 1,
      }),
    ).toMatchObject({
      ok: true,
      value: { targetId: 2n, event: { event: { defaultPrevented: true } } },
    });

    const capturedPress = router.press({
      kind: "pointer",
      pointerId: 3,
      phase: "press",
      column: 3,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(capturedPress).toMatchObject({ ok: true });
    expect(router.capture(3, 2n)).toEqual({ ok: true, value: true });
    expect(
      router.release({
        kind: "pointer",
        pointerId: 3,
        phase: "release",
        column: 7,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: 2n, activated: false, captured: true } });

    expect(
      router.move({
        kind: "pointer",
        pointerId: 3,
        phase: "move",
        column: 7,
        row: 0,
        gesture: "drag",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: null } });

    const cancelPress = router.press({
      kind: "pointer",
      pointerId: 4,
      phase: "press",
      column: 3,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(cancelPress).toMatchObject({ ok: true });
    expect(router.cancel(4)).toMatchObject({
      ok: true,
      value: { targetId: 2n, cancelled: true, event: { event: { kind: "pointer" } } },
    });
  });

  it("activates a nested owner when press and release land on different children", () => {
    const hitTester = new HitTester();
    expect(
      hitTester.replace([
        {
          targetId: 2n,
          ownerId: 1n,
          rect: { column: 0, row: 0, width: 2, height: 1 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
        {
          targetId: 3n,
          ownerId: 1n,
          rect: { column: 2, row: 0, width: 2, height: 1 },
          layer: "content",
          paintOrder: 1,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, 1n)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(3n, 1n)).ok).toBe(true);
    const router = new PointerRouter(hitTester, dispatcher);
    expect(
      router.press({
        kind: "pointer",
        pointerId: 1,
        phase: "press",
        column: 0,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: 2n, ownerId: 1n } });
    expect(
      router.release({
        kind: "pointer",
        pointerId: 1,
        phase: "release",
        column: 2,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({
      ok: true,
      value: { targetId: 3n, ownerId: 1n, activated: true, cancelled: false },
    });
  });

  it("filters disabled and inert pointer targets before dispatch", () => {
    const hitTester = new HitTester();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null, true)).ok).toBe(true);
    expect(
      hitTester.replace([
        {
          targetId: 1n,
          ownerId: 1n,
          rect: { column: 0, row: 0, width: 2, height: 1 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    const router = new PointerRouter(hitTester, dispatcher);
    expect(
      router.press({
        kind: "pointer",
        pointerId: 1,
        phase: "press",
        column: 0,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: null, cancelled: false } });

    expect(dispatcher.replaceTargets([pointerTarget(1n, null, false)]).ok).toBe(true);
    expect(
      dispatcher.replaceTargets([
        {
          ...pointerTarget(1n, null),
          pointerEvents: "none",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(
      router.wheel({
        kind: "wheel",
        pointerId: 2,
        column: 0,
        row: 0,
        deltaColumn: 0,
        deltaRow: 1,
      }),
    ).toMatchObject({ ok: true, value: { targetId: null, cancelled: false } });
  });

  it("rejects malformed geometry and duplicate targets with typed errors", () => {
    const hitTester = new HitTester({ maxRegions: 1 });
    const malformed = hitTester.replace([
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0.5, row: 0, width: 1, height: 1 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]);
    expect(malformed).toMatchObject({ ok: false, error: { code: "interaction-hit-test-invalid" } });

    const dispatcher = new EventDispatcher({ maxTargets: 1 });
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(1n, null))).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    expect(dispatcher.registerTarget(pointerTarget(2n, null))).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
  });
});
