import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackendWatch } from "../src/native-backend-watch.ts";

describe("backend watch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("leaves no timer after the first-frame check on a terminal that never upgrades", () => {
    const check = vi.fn<() => void>();
    const watch = createBackendWatch(check, () => false);
    watch.afterFirstFrame();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(150);
    expect(check).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(120_000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("re-checks a bounded number of times after a read, then goes quiet", () => {
    const check = vi.fn<() => void>();
    const watch = createBackendWatch(check, () => false);
    watch.afterRead();
    watch.afterRead(); // coalesced: no second timer
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(10_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(check).toHaveBeenCalledTimes(4);
  });

  it("stops re-checking once settled", () => {
    let settled = false;
    const watch = createBackendWatch(
      () => undefined,
      () => settled,
    );
    watch.afterRead();
    settled = true;
    vi.advanceTimersByTime(25);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("arms nothing for a read when already settled", () => {
    createBackendWatch(
      () => undefined,
      () => true,
    ).afterRead();
    expect(vi.getTimerCount()).toBe(0);
  });
});
