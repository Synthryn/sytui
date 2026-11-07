import { describe, expect, it, vi } from "vitest";

import { isNativeBackpressure, retryWhileNativeBackpressured } from "../src/native-backpressure.ts";

const QUEUE_FULL = new Error("SYTUI_NAPI_INVALID_STATE: native pending work queue is full (5 > 4)");
const RESIDENT_LIMIT = new Error(
  "SYTUI_NAPI_INVALID_STATE: native pending work exceeds shared resident limit (9 > 8)",
);

/** An operation that throws `failure` for its first `failures` calls, then returns `value`. */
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
