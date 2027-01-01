import { describe, expect, it, vi } from "vitest";

import {
  isNativeBackpressure,
  noteNativeProgress,
  retryWhileNativeBackpressured,
} from "../../src/host/native-backpressure.ts";
import { loadNativeBinding } from "../../src/host/native-loader.ts";

const { messages } = loadNativeBinding();
const QUEUE_FULL = new Error(`SYTUI_NAPI_INVALID_STATE: ${messages.queueFull} (5 > 4)`);
const RESIDENT_LIMIT = new Error(`SYTUI_NAPI_INVALID_STATE: ${messages.residentLimit} (9 > 8)`);

function failingFirst<Value>(failures: number, failure: Error, value: Value): () => Value {
  let remaining = failures;
  return () => {
    remaining -= 1;
    if (remaining >= 0) throw failure;
    return value;
  };
}

describe("native backpressure classification", () => {
  it("retries only the drainable queue-full refusal", async () => {
    expect(isNativeBackpressure(QUEUE_FULL)).toBe(true);
    expect(isNativeBackpressure(RESIDENT_LIMIT)).toBe(false);
    expect(isNativeBackpressure(new Error("something else"))).toBe(false);

    const operation = vi.fn<() => string>(failingFirst(2, QUEUE_FULL, "admitted"));
    const result = await retryWhileNativeBackpressured(operation);
    expect(result).toBe("admitted");
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it("fails a permanent resident-limit refusal at once instead of waiting", () => {
    let attempts = 0;
    expect(() =>
      retryWhileNativeBackpressured(() => {
        attempts += 1;
        throw RESIDENT_LIMIT;
      }),
    ).toThrow(RESIDENT_LIMIT);
    expect(attempts).toBe(1);
  });
});

describe("native backpressure limit", () => {
  it("offers nothing again once it was stopped while it waited", async () => {
    let going = true;
    const operation = vi.fn<() => string>(failingFirst(1, QUEUE_FULL, "admitted"));
    const waiting = retryWhileNativeBackpressured(operation, () => going);
    going = false;
    await expect(waiting).rejects.toBe(QUEUE_FULL);
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("waits for room that a promise refuses as it does for a thrown refusal", async () => {
    const admit = failingFirst(2, QUEUE_FULL, "admitted");
    const operation = vi.fn<() => Promise<string>>(() => Promise.resolve().then(admit));
    expect(await retryWhileNativeBackpressured(operation)).toBe("admitted");
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it("does not count the time in which the app itself was busy", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    try {
      const admit = failingFirst(3, QUEUE_FULL, "admitted");
      const waiting = retryWhileNativeBackpressured(() => {
        // Work that holds the event loop for longer than the whole limit.
        vi.advanceTimersByTime(11_000);
        return admit();
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await waiting).toBe("admitted");
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits past the limit while work completes, then fails once the worker stalls", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    try {
      let outcome: unknown = "waiting";
      const waiting = Promise.resolve(
        retryWhileNativeBackpressured(() => {
          throw QUEUE_FULL;
        }),
      ).catch((error: unknown) => {
        outcome = error;
      });
      for (let second = 0; second < 30; second += 5) {
        await vi.advanceTimersByTimeAsync(5_000);
        noteNativeProgress();
      }
      expect(outcome).toBe("waiting");
      await vi.advanceTimersByTimeAsync(11_000);
      await waiting;
      expect(outcome).toBe(QUEUE_FULL);
    } finally {
      vi.useRealTimers();
    }
  });
});
