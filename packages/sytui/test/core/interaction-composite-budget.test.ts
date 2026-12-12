import { describe, expect, it } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { CompositeKeyRouter, KeyboardRouter } from "../../src/core/interaction-keyboard.ts";
import { MAX_COMPOSITE_KEYS } from "../../src/core/interaction-shared.ts";
import { context, pointerTarget, stroke } from "./interaction-support.ts";

// Each pressable owns Enter and Space, so more than half the composite budget
// in pressables used to fail every keyboard route of the scene.
const PRESSABLES = MAX_COMPOSITE_KEYS / 2 + 44;

describe("composite key budget", () => {
  it("routes keys in a scene with more pressables than the composite budget", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    for (let index = 0; index < PRESSABLES; index += 1) {
      const node = BigInt(index + 2);
      expect(dispatcher.registerTarget(pointerTarget(node, null)).ok).toBe(true);
      expect(
        registry.register({
          id: `press.${index}`,
          title: `press ${index}`,
          source: "focused-component",
          targetId: node,
          keyboardRoutes: [{ keys: [stroke("Enter")] }, { keys: [stroke("Space")] }],
        }).ok,
      ).toBe(true);
    }
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const router = new KeyboardRouter(
      registry,
      dispatcher,
      new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 }),
    );

    const focused = BigInt(PRESSABLES);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("Enter")] },
        { ...context, focusedNodeId: focused },
      ),
    ).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: focused,
        command: { commandId: `press.${PRESSABLES - 2}` },
      },
    });
    expect(router.compositeInspection?.contractCount).toBe(1);
  });

  it("still fires a single key at once when it also starts a longer chord", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    for (const [id, keys] of [
      ["leader.toggle", [stroke("k", ["control"])]],
      ["leader.palette", [stroke("k", ["control"]), stroke("p")]],
    ] as const) {
      expect(
        registry.register({ id, title: id, source: "application", keyboardRoutes: [{ keys }] }).ok,
      ).toBe(true);
    }
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "leader.toggle" } },
    });
    expect(composites.pending).toEqual([]);
  });
});
