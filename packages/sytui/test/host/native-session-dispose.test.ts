import { describe, expect, it, vi } from "vitest";

import { loadNativeBinding } from "../../src/host/native-loader.ts";
import { NativeSliceScheduler } from "../../src/host/native-scheduler.ts";
import {
  disposeNativeSessionWithRetry,
  disposeNativeSessionWithRetryAsync,
} from "../../src/host/native-session-dispose.ts";
import { fakeSession } from "./native-scheduler-support.ts";

// The real artifact's own message, as the Rust worker raises it.
const INCOMPLETE = `SYTUI_NAPI_INTERNAL: ${loadNativeBinding().messages.incompleteDisposal}`;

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
    // Time moves only with the attempts, so a stalled runner cannot close the window early.
    vi.spyOn(performance, "now").mockImplementation(() => session.calls * 10);
    expect(() => disposeNativeSessionWithRetry(session, 30)).toThrow(/did not complete/);
    expect(session.calls).toBe(3);
  });

  it("does not retry a different error", () => {
    const session = flakySession(1, "something else");
    expect(() => disposeNativeSessionWithRetry(session)).toThrow("something else");
    expect(session.calls).toBe(1);
  });
});

/** A session whose shutdown completes only once other work of this thread has run. */
function sessionWaitingForThisThread() {
  const state = { ready: false, calls: 0 };
  setImmediate(() => {
    state.ready = true;
  });
  const attempt = (): void => {
    state.calls += 1;
    if (!state.ready) throw new Error(INCOMPLETE);
  };
  return { state, attempt };
}

describe("disposal that leaves the thread free", () => {
  it("lets other work run between the attempts", async () => {
    const { state, attempt } = sessionWaitingForThisThread();
    await disposeNativeSessionWithRetryAsync({ dispose: attempt });
    expect(state.calls).toBeGreaterThan(1);
  });

  it("lets an attempt hold the thread only briefly, until the window has elapsed", async () => {
    const waits: (number | undefined)[] = [];
    vi.spyOn(performance, "now").mockImplementation(() => waits.length * 10);
    const slow = {
      dispose(waitMs?: number): void {
        waits.push(waitMs);
        throw new Error(INCOMPLETE);
      },
    };
    await expect(disposeNativeSessionWithRetryAsync(slow, 20)).rejects.toThrow(/did not complete/);
    expect(waits).toEqual([10, 10, undefined]);
  });

  it("gives up once the window elapses, and at once on a different error", async () => {
    const stuck = flakySession(Number.POSITIVE_INFINITY);
    vi.spyOn(performance, "now").mockImplementation(() => stuck.calls * 10);
    await expect(disposeNativeSessionWithRetryAsync(stuck, 30)).rejects.toThrow(/did not complete/);
    expect(stuck.calls).toBe(4);
    const broken = flakySession(1, "something else");
    await expect(disposeNativeSessionWithRetryAsync(broken)).rejects.toThrow("something else");
    expect(broken.calls).toBe(1);
  });

  it("is how a scheduler with output to finish closes its session", async () => {
    const { state, attempt } = sessionWaitingForThisThread();
    const fixture = fakeSession([]);
    const scheduler = new NativeSliceScheduler({
      session: {
        ...fixture.session,
        dispose: () => {
          attempt();
          fixture.session.dispose();
        },
      },
      beforeSessionDispose: () => undefined,
    });
    await scheduler.disposeAsync();
    expect(state.calls).toBeGreaterThan(1);
    expect(fixture.disposed()).toBe(true);
  });
});
