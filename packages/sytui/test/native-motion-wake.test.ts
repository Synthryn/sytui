import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { NativeMotionWake } from "../src/native-motion-wake.ts";
import { TerminalFocus } from "../src/runtime/terminal-focus.ts";

describe("native motion wake", () => {
  const focus = new TerminalFocus();
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a held wake asks again until the terminal has caught up", () => {
    let held = true;
    const wake = vi.fn<() => void>();
    const motion = new NativeMotionWake(
      () => true,
      wake,
      () => held,
      () => focus,
    );
    motion.schedule({ motionWakeDelayMicros: "50000" });
    vi.advanceTimersByTime(3_000);
    expect(wake).not.toHaveBeenCalled();
    held = false;
    vi.advanceTimersByTime(25);
    expect(wake).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  test("a commit during a hold replaces the waiting retry", () => {
    let held = true;
    const wake = vi.fn<() => void>();
    const motion = new NativeMotionWake(
      () => true,
      wake,
      () => held,
      () => focus,
    );
    motion.schedule({ motionWakeDelayMicros: "50000" });
    vi.advanceTimersByTime(60);
    motion.schedule({ motionWakeDelayMicros: "50000" });
    held = false;
    vi.advanceTimersByTime(1_000);
    expect(wake).toHaveBeenCalledTimes(1);
  });
});
