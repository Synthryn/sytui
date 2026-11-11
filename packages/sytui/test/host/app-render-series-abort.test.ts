import { describe, expect, it, vi } from "vitest";

import { retryAfterNativeAbort } from "../../src/host/app-render-series.ts";
import {
  isNativeOutputAbortCancellation,
  NativeOutputBarrierQueue,
} from "../../src/host/native-output.ts";

async function abortError(): Promise<unknown> {
  const queue = new NativeOutputBarrierQueue();
  queue.register("seed", "seed-frame", "1");
  queue.complete({ transaction: "seed", frame: "seed-frame", rootEpoch: "1" });
  queue.registerPending("tx", "frame", "2");
  const pending = queue.wait("tx");
  queue.cancel("frame", "2");
  return pending.catch((error: unknown) => error);
}

describe("retryAfterNativeAbort", () => {
  it("recognises an aborted root, also through a wrapping cause", async () => {
    const abort = await abortError();
    expect(isNativeOutputAbortCancellation(abort)).toBe(true);
    expect(isNativeOutputAbortCancellation(new Error("wrap", { cause: abort }))).toBe(true);
    expect(isNativeOutputAbortCancellation(new Error("plain"))).toBe(false);
  });

  it("rebuilds after aborts and returns the first settled render", async () => {
    const abort = await abortError();
    const render = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(abort)
      .mockRejectedValueOnce(abort)
      .mockResolvedValue("ok");
    const result = await retryAfterNativeAbort(render);
    expect([result, render.mock.calls.length]).toEqual(["ok", 3]);
  });

  it("gives up after a bounded number of aborts and never retries other failures", async () => {
    const abort = await abortError();
    let calls = 0;
    await expect(
      retryAfterNativeAbort(() => {
        calls += 1;
        return Promise.reject(abort);
      }),
    ).rejects.toBe(abort);
    expect(calls).toBe(9);

    const failure = new Error("boom");
    calls = 0;
    await expect(
      retryAfterNativeAbort(() => {
        calls += 1;
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    expect(calls).toBe(1);
  });
});
