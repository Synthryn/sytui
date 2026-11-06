import { describe, expect, it } from "vitest";

import { disposeNativeSessionWithRetry } from "../src/native-session-dispose.ts";

const INCOMPLETE =
  "SYTUI_NAPI_INTERNAL: native session worker did not quiesce before the shutdown deadline";

function flakySession(failures: number, message = INCOMPLETE): { calls: number; dispose(): void } {
  return {
    calls: 0,
    dispose() {
      this.calls += 1;
      if (this.calls <= failures) throw new Error(message);
    },
  };
}

describe("disposeNativeSessionWithRetry", () => {
  it("retries the incomplete-shutdown error until disposal completes", () => {
    const session = flakySession(3);
    disposeNativeSessionWithRetry(session);
    expect(session.calls).toBe(4);
  });

  it("rethrows the incomplete-shutdown error once the window elapses", () => {
    const session = flakySession(Number.POSITIVE_INFINITY);
    expect(() => disposeNativeSessionWithRetry(session, 30)).toThrow(/did not quiesce/);
    expect(session.calls).toBeGreaterThan(1);
  });

  it("does not retry a different error", () => {
    const session = flakySession(1, "something else");
    expect(() => disposeNativeSessionWithRetry(session)).toThrow("something else");
    expect(session.calls).toBe(1);
  });
});
