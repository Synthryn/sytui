import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";

import {
  INCOMPLETE_DISPOSAL,
  disposeNativeSessionWithRetry,
} from "../src/native-session-dispose.ts";

const INCOMPLETE = `SYTUI_NAPI_INTERNAL: ${INCOMPLETE_DISPOSAL}`;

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
  it("matches the message the Rust worker raises", () => {
    const lifecycle = readFileSync(
      new URL(
        "../../../crates/sytui-native-session/src/session/worker/lifecycle.rs",
        import.meta.url,
      ),
      "utf8",
    );
    expect(lifecycle).toContain(`"${INCOMPLETE_DISPOSAL}"`);
  });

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
