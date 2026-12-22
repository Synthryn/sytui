import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { InputInteractionHost, type InputEvent } from "../../src/host/index.ts";
import { adaptInteractionSnapshot } from "../../src/receipt-boundary-issuance.ts";

const ENTER: InputEvent = {
  type: "key",
  key: "Enter",
  shiftedKey: "Enter",
  baseLayoutKey: "Enter",
  modifiers: [],
  eventType: "press",
  routeGeneration: "0",
};

/** Every focusable target binds the same chord; only chords reach the composite router. */
function overlappingHost(count: number): InputInteractionHost {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const nodeIds = Array.from({ length: count }, (_unused, index) => BigInt(index + 2));
  for (const nodeId of nodeIds) {
    expect(
      dispatcher.registerTarget({
        nodeId,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      }),
    ).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: `press.${String(nodeId)}`,
        title: "press",
        source: "application",
        targetId: nodeId,
        keyboardRoutes: [{ keys: [{ key: "enter" }, { key: "enter" }] }],
      }),
    ).toMatchObject({ ok: true });
  }
  expect(focus.registerScope({ id: "main", nodeIds })).toMatchObject({ ok: true });
  expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
  return new InputInteractionHost({ commands, dispatcher, focus, hitTester: new HitTester() });
}

describe("SyTUI host with many overlapping key contracts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("publishes a bounded conflict list with the total count", () => {
    const host = overlappingHost(40);
    expect(host.dispatch(ENTER)).toMatchObject({ ok: true });
    expect(host.snapshot.compositeKey?.conflicts).toHaveLength(780);

    const published = adaptInteractionSnapshot(host.snapshot);
    expect(published.focusedNodeId).toBe(2n);
    expect(published.keySequence?.contracts).toHaveLength(40);
    expect(published.keySequence?.conflicts).toHaveLength(512);
    expect(published.keySequence?.conflictCount).toBe(780);
    expect(published.keySequence?.conflicts[0]).toEqual(host.snapshot.compositeKey?.conflicts[0]);
  });

  it("routes a key and reads focus without building the conflict list", () => {
    const host = overlappingHost(210);
    const conflictCount = (210 * 209) / 2;
    const freeze = vi.spyOn(Object, "freeze");

    expect(host.dispatch(ENTER)).toMatchObject({ ok: true });
    expect(host.snapshot.focusedNodeId).toBe(2n);
    expect(adaptInteractionSnapshot(host.snapshot).focusedNodeId).toBe(2n);
    // Every conflict record is frozen, so an eager build cannot stay below this.
    expect(freeze.mock.calls.length).toBeLessThan(conflictCount);

    expect(host.snapshot.compositeKey?.conflicts).toHaveLength(conflictCount);
  });
});
