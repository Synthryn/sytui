import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sleep, startImmediate, startInterval, startTimer } from "../src/runtime/timers.ts";
import { OverlayStore } from "../src/profile/overlay-store.ts";

describe("timer seam", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires a timer once and never after cancel", () => {
    const fired = vi.fn<() => void>();
    startTimer(fired, 10);
    const cancelled = vi.fn<() => void>();
    startTimer(cancelled, 10).cancel();

    vi.advanceTimersByTime(50);

    expect(fired).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
  });

  it("repeats an interval until it is cancelled", () => {
    const tick = vi.fn<() => void>();
    const interval = startInterval(tick, 10);

    vi.advanceTimersByTime(30);
    interval.cancel();
    vi.advanceTimersByTime(30);

    expect(tick).toHaveBeenCalledTimes(3);
  });

  it("cancels an immediate before it runs", () => {
    const ran = vi.fn<() => void>();
    startImmediate(ran).cancel();

    vi.runAllTimers();

    expect(ran).not.toHaveBeenCalled();
  });

  it("resolves a sleep after its delay", async () => {
    let slept = false;
    const sleeping = (async (): Promise<void> => {
      await sleep(100);
      slept = true;
    })();

    await vi.advanceTimersByTimeAsync(99);
    expect(slept).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await sleeping;

    expect(slept).toBe(true);
  });
});

describe("timer cleanup on dispose", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops the profile overlay refresh when the store is disposed", () => {
    const describeOverlay = vi.fn<() => string>(() => "label");
    const store = new OverlayStore(describeOverlay);
    store.toggle();
    expect(vi.getTimerCount()).toBe(1);

    store.dispose();

    expect(vi.getTimerCount()).toBe(0);
  });
});
