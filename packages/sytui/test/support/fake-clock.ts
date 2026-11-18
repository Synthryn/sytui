import type { vi } from "vitest";

/**
 * Fake timers for component tests: `setTimeout` and `Date` are driven by
 * `vi.advanceTimersByTimeAsync`. The clock also follows real time, so the
 * harness's own waits still resolve; keep a wide margin around each delay.
 */
export const FAKE_CLOCK: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout", "Date"],
  shouldAdvanceTime: true,
};
