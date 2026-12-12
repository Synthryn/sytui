import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MACROTASK_SCHEDULER } from "../../src/host/callback-registry.ts";
import { startEngineTimer } from "../../src/runtime/timers.ts";

const FAKE_TIMEOUTS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout"],
};

/** Real event-loop turns, bounded so a task stuck on the fake clock fails instead of hanging. */
async function turnsUntil(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 50 && !done(); turn += 1) await nextTurn();
}

describe("engine timers under a test's fake clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the frame follow-up without advancing fake timers", async () => {
    vi.useFakeTimers(FAKE_TIMEOUTS);
    let ran = false;
    DEFAULT_MACROTASK_SCHEDULER(() => {
      ran = true;
    });
    await turnsUntil(() => ran);
    expect(ran).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels an engine timer that has not fired", async () => {
    vi.useFakeTimers(FAKE_TIMEOUTS);
    let ran = false;
    let witness = false;
    startEngineTimer(() => {
      ran = true;
    }, 0).cancel();
    startEngineTimer(() => {
      witness = true;
    }, 0);
    await turnsUntil(() => witness);
    expect(witness).toBe(true);
    expect(ran).toBe(false);
  });
});
