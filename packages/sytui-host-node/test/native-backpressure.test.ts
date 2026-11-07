import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  isNativeBackpressure,
  QUEUE_FULL_REFUSAL,
  retryWhileNativeBackpressured,
} from "../src/native-backpressure.ts";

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

describe("native refusal text", () => {
  it("matches the Rust constants the host classifies", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../crates/sytui-native-session/src/session/types/state.rs",
      ),
      "utf8",
    );
    const constant = (name: string): string | undefined =>
      new RegExp(`const ${name}: &str = "([^"]+)";`).exec(source)?.[1];
    expect(constant("QUEUE_FULL_REFUSAL")).toBe(QUEUE_FULL_REFUSAL);
    expect(isNativeBackpressure(new Error(String(constant("RESIDENT_LIMIT_REFUSAL"))))).toBe(false);
  });
});
