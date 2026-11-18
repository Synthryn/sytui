import { describe, expect, it } from "vitest";
import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";

const target = (nodeId: bigint, parentId: bigint | null): InteractionTarget => ({
  nodeId,
  parentId,
  layer: "content",
  visible: true,
  pointerEvents: "auto",
  focusable: true,
  disabled: false,
});

// Ancestry is walked once per target: a chain stops at a target already walked to its root.
describe("target replacement ancestry", () => {
  it("accepts siblings and descendants that share validated ancestors", () => {
    const dispatcher = new EventDispatcher();
    const targets = [
      target(1n, null),
      target(2n, 1n),
      target(3n, 2n),
      target(4n, 2n),
      target(5n, 4n),
    ];

    expect(dispatcher.replaceTargets(targets)).toEqual({ ok: true, value: true });
    expect(dispatcher.getTarget(5n)?.parentId).toBe(4n);
  });

  it("refuses a cycle listed after chains that already reached the root", () => {
    const targets = [target(1n, null), target(2n, 1n), target(3n, 4n), target(4n, 3n)];

    expect(new EventDispatcher().replaceTargets(targets)).toMatchObject({
      ok: false,
      error: { expected: ["an acyclic target parent graph"], received: ["4"] },
    });
  });

  it("refuses a parent outside the set below shared ancestors", () => {
    const targets = [target(1n, null), target(2n, 1n), target(3n, 2n), target(4n, 9n)];

    expect(new EventDispatcher().replaceTargets(targets)).toMatchObject({
      ok: false,
      error: { expected: ["every parent in the target set"], received: ["9"] },
    });
  });

  it("refuses a chain that leads into a cycle from an earlier target", () => {
    const targets = [target(1n, 2n), target(2n, 3n), target(3n, 2n), target(4n, 1n)];

    expect(new EventDispatcher().replaceTargets(targets)).toMatchObject({
      ok: false,
      error: { expected: ["an acyclic target parent graph"] },
    });
  });
});
