import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MACROTASK_SCHEDULER } from "../../src/host/callback-registry.ts";
import { startEngineTimer } from "../../src/runtime/timers.ts";

const FAKE_TIMEOUTS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout"],
};

const realSetTimeout = setTimeout;

/** Timers of equal delay fire in the order they were started, so earlier engine timers have run. */
async function earlierTimersRan(): Promise<void> {
  await new Promise((resolve) => realSetTimeout(resolve, 0));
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
    await earlierTimersRan();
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
    await earlierTimersRan();
    expect(witness).toBe(true);
    expect(ran).toBe(false);
  });
});
