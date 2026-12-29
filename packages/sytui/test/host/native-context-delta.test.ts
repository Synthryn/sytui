import { describe, expect, it } from "vitest";
import type { NativeCommitContext } from "../../src/host/index.ts";
import { NativeContextDeltaTracker } from "../../src/host/native-context-delta.ts";

type States = NonNullable<NativeCommitContext["styleStates"]>;
type State = States[number];

const state = (node: number, hover = false): State => ({
  node: String(node),
  generation: "1",
  hover,
});

/** Sends each list in turn and rebuilds what the native side then holds, from full and delta sends. */
function replay(lists: readonly (readonly State[])[]): {
  held: State[];
  sent: number[];
} {
  const tracker = new NativeContextDeltaTracker();
  const held = new Map<string, State>();
  const sent = lists.map((styleStates) => {
    const { delta, styleStates: changed = [] } = tracker.plan({
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 80,
      rows: 24,
      styleStates,
    });
    tracker.admitted();
    for (const node of delta.removedStyleStates ?? []) held.delete(node);
    for (const entry of changed) held.set(entry.node, entry);
    return changed.length;
  });
  return { held: [...held.values()].toSorted((a, b) => Number(a.node) - Number(b.node)), sent };
}

describe("the commit context sent as changes", () => {
  it("sends an entry that changed in place and nothing for equal copies", () => {
    const first = [state(1), state(2), state(3)];
    const moved = [state(1), state(2, true), state(3)];
    const { held, sent } = replay([first, moved, moved.map((entry) => ({ ...entry })), first]);
    expect(sent).toEqual([3, 1, 0, 1]);
    expect(held).toEqual(first);
  });

  it("keeps what native holds equal to the list when entries leave, join and change places", () => {
    const last = [state(4), state(2), state(5, true)];
    const { held } = replay([
      [state(1), state(2), state(3)],
      [state(1), state(2, true), state(3)],
      [state(3), state(2), state(1)],
      [state(3), state(4), state(1)],
      last,
    ]);
    expect(held).toEqual([state(2), state(4), state(5, true)]);
  });
});
