import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  driveTimers,
  sleep,
  startImmediate,
  startInterval,
  startTimer,
} from "../src/runtime/timers.ts";
import { OverlayStore } from "../src/profile/overlay-store.ts";

describe("timers", () => {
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

  it("counts the whole delay again after a restart, on the clock a test drives too", () => {
    const plain = vi.fn<() => void>();
    const timer = startTimer(plain, 10);
    vi.advanceTimersByTime(9);
    timer.restart();
    vi.advanceTimersByTime(9);
    expect(plain).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(plain).toHaveBeenCalledTimes(1);

    const clock = driveTimers();
    try {
      const fired = vi.fn<() => void>();
      const restarted = startTimer(fired, 60_000);
      clock.pass(50_000);
      restarted.restart();
      expect(clock.runNext(50_000)).toBeNull();
      expect(clock.runNext(60_000)).toBeGreaterThan(50_000);
      expect(fired).toHaveBeenCalledTimes(1);
      expect(clock.runNext(120_000)).toBeNull();
    } finally {
      clock.release();
    }
  });

  it("repeats an interval until it is cancelled", () => {
    const tick = vi.fn<() => void>();
    const interval = startInterval(tick, 10);

    vi.advanceTimersByTime(30);
    interval.cancel();
    vi.advanceTimersByTime(30);

    expect(tick).toHaveBeenCalledTimes(3);
  });

  it("runs an immediate unless it was cancelled", () => {
    const ran = vi.fn<() => void>();
    startImmediate(ran);
    const cancelled = vi.fn<() => void>();
    startImmediate(cancelled).cancel();

    vi.runAllTimers();

    expect(ran).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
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

  it("stops the profile overlay refresh when the store is disposed", () => {
    const store = new OverlayStore(() => "label");
    store.toggle();
    expect(vi.getTimerCount()).toBe(1);

    store.dispose();

    expect(vi.getTimerCount()).toBe(0);
  });
});
