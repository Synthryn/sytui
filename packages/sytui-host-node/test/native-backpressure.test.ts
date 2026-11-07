import { describe, expect, it } from "vitest";

import { isNativeBackpressure, retryWhileNativeBackpressured } from "../src/native-backpressure.ts";

const QUEUE_FULL = new Error("SYTUI_NAPI_INVALID_STATE: native pending work queue is full (5 > 4)");
const RESIDENT_LIMIT = new Error(
  "SYTUI_NAPI_INVALID_STATE: native pending work exceeds shared resident limit (9 > 8)",
);

describe("native backpressure classification", () => {
  it("retries only the drainable queue-full refusal", async () => {
    expect(isNativeBackpressure(QUEUE_FULL)).toBe(true);
    expect(isNativeBackpressure(RESIDENT_LIMIT)).toBe(false);

    let attempts = 0;
    const result = await retryWhileNativeBackpressured(() => {
      attempts += 1;
      if (attempts < 3) throw QUEUE_FULL;
      return "admitted";
    });
    expect(result).toBe("admitted");
    expect(attempts).toBe(3);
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
