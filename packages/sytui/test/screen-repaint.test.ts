import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ScreenRepaintModule from "../src/screen-repaint.ts";

describe("ScreenRepaint", () => {
  let ScreenRepaint: typeof ScreenRepaintModule.ScreenRepaint;
  let SCREEN_REPAINT_INTERVAL_MS: typeof ScreenRepaintModule.SCREEN_REPAINT_INTERVAL_MS;

  beforeEach(async () => {
    // Engine timers keep the clock they were loaded with, so fake it before loading them.
    vi.useFakeTimers();
    vi.resetModules();
    ({ ScreenRepaint, SCREEN_REPAINT_INTERVAL_MS } = await import("../src/screen-repaint.ts"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("repaints at once and folds a burst into one more repaint", async () => {
    const run = vi.fn<() => Promise<void>>(async () => {});
    const repaint = new ScreenRepaint(run, vi.fn<(error: unknown) => void>());
    repaint.request();
    expect(run).toHaveBeenCalledTimes(1);

    for (let index = 0; index < 20; index += 1) repaint.request();
    await vi.advanceTimersByTimeAsync(SCREEN_REPAINT_INTERVAL_MS - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SCREEN_REPAINT_INTERVAL_MS * 4);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("says that the terminal was only resized when no folded request came from elsewhere", async () => {
    const run = vi.fn<(resized: boolean) => Promise<void>>(async () => {});
    const repaint = new ScreenRepaint(run, vi.fn<(error: unknown) => void>());
    repaint.request(true);
    repaint.request(true);
    repaint.request();
    repaint.request(true);
    await vi.advanceTimersByTimeAsync(SCREEN_REPAINT_INTERVAL_MS);
    repaint.request(true);
    await vi.advanceTimersByTimeAsync(SCREEN_REPAINT_INTERVAL_MS);
    expect(run.mock.calls).toEqual([[true], [false], [true]]);
  });

  it("reports a failed repaint and still serves the next request", async () => {
    const failure = new Error("write failed");
    const run = vi.fn<() => Promise<void>>().mockRejectedValueOnce(failure).mockResolvedValue();
    const onError = vi.fn<(error: unknown) => void>();
    const repaint = new ScreenRepaint(run, onError);
    repaint.request();
    await vi.advanceTimersByTimeAsync(SCREEN_REPAINT_INTERVAL_MS);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);

    repaint.request();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("drops a waiting repaint when the app closes", async () => {
    const run = vi.fn<() => Promise<void>>(async () => {});
    const repaint = new ScreenRepaint(run, vi.fn<(error: unknown) => void>());
    repaint.request();
    repaint.request();
    repaint.close();
    await vi.advanceTimersByTimeAsync(SCREEN_REPAINT_INTERVAL_MS * 2);
    repaint.request();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
