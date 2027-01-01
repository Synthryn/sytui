import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import {
  forgetNativeWorker,
  isNativeRefusedForNow,
  noteNativeProgress,
  retryWhileNativeBackpressured,
  watchNativeWorker,
} from "../../src/host/native-backpressure.ts";
import { loadNativeBinding } from "../../src/host/native-loader.ts";

setFlagsFromString("--expose-gc");
const isCollector = (value: unknown): value is () => void => typeof value === "function";
const collect: unknown = runInNewContext("gc");

const { messages } = loadNativeBinding();
const QUEUE_FULL = new Error(`SYTUI_NAPI_INVALID_STATE: ${messages.queueFull} (5 > 4)`);
const RECOVERING = new Error(
  "SYTUI_NAPI_OUTPUT_RECOVERING: native terminal output is desynchronized",
);
const RESIDENT_LIMIT = new Error(`SYTUI_NAPI_INVALID_STATE: ${messages.residentLimit} (9 > 8)`);

function collectGarbage(): void {
  if (!isCollector(collect)) throw new Error("no garbage collector to ask");
  collect();
}

/** Its own function, so that no frame of a test still holds the session. */
function watchDroppedWorker(): WeakRef<object> {
  const session = {};
  watchNativeWorker(session, () => true);
  return new WeakRef(session);
}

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
    expect(isNativeRefusedForNow(QUEUE_FULL)).toBe(true);
    expect(isNativeRefusedForNow(RESIDENT_LIMIT)).toBe(false);
    expect(isNativeRefusedForNow(new Error("something else"))).toBe(false);

    const operation = vi.fn<() => string>(failingFirst(2, QUEUE_FULL, "admitted"));
    const result = await retryWhileNativeBackpressured(operation);
    expect(result).toBe("admitted");
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it("outwaits the repair of a damaged screen", async () => {
    expect(isNativeRefusedForNow(RECOVERING)).toBe(true);
    const operation = vi.fn<() => string>(failingFirst(3, RECOVERING, "admitted"));
    expect(await retryWhileNativeBackpressured(operation)).toBe("admitted");
    expect(operation).toHaveBeenCalledTimes(4);
  });

  it("ends every wait at once with the error of a repair that failed for good", async () => {
    const failure = new Error("SYTUI_NAPI_INVALID_STATE: native terminal write failed");
    const operations = Array.from({ length: 3 }, () =>
      vi.fn<() => string>(failingFirst(2, RECOVERING, "admitted")),
    );
    for (const operation of operations)
      operation
        .mockImplementationOnce(() => {
          throw RECOVERING;
        })
        .mockImplementationOnce(() => {
          throw failure;
        });
    const waits = operations.map((operation) =>
      Promise.resolve(retryWhileNativeBackpressured(operation)),
    );
    expect(await Promise.allSettled(waits)).toEqual(
      operations.map(() => ({ status: "rejected", reason: failure })),
    );
    for (const operation of operations) expect(operation).toHaveBeenCalledTimes(2);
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

  it("waits as long as a stopped terminal holds the worker, then counts again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    const session = {};
    let writing = true;
    watchNativeWorker(session, () => writing);
    try {
      let outcome: unknown = "waiting";
      const waiting = Promise.resolve(
        retryWhileNativeBackpressured(() => {
          throw QUEUE_FULL;
        }),
      ).catch((error: unknown) => {
        outcome = error;
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(outcome).toBe("waiting");
      writing = false;
      await vi.advanceTimersByTimeAsync(11_000);
      await waiting;
      expect(outcome).toBe(QUEUE_FULL);
    } finally {
      forgetNativeWorker(session);
      vi.useRealTimers();
    }
  });

  it("does not wait for the worker of a session that was dropped and never disposed", async () => {
    const watched = watchDroppedWorker();
    // A target that was just referred to stays until the current job is over.
    await new Promise(setImmediate);
    collectGarbage();
    expect(watched.deref()).toBeUndefined();

    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    try {
      const outcome = Promise.allSettled([
        retryWhileNativeBackpressured(() => {
          throw QUEUE_FULL;
        }),
      ]);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await outcome).toEqual([{ status: "rejected", reason: QUEUE_FULL }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
