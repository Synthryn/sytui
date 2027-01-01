import { describe, expect, it, vi } from "vitest";

import {
  awaitNativeFacadeRoute,
  detachNativeFacadeResources,
  disposeNativeFacadeResources,
  disposeNativeFacadeSession,
  type NativeFacadeRouteScheduler,
} from "../src/native-facade-disposal.ts";
import { attachNativeFacade, createNativeFacadeBridge } from "../src/native-facade.ts";
import {
  acquireNativeSessionLease,
  deferNativeSessionLeaseUntilDisposed,
  markNativeSessionHostClosed,
  registerNativeSessionLease,
} from "../src/native-session-lease.ts";
import { appFixture, directSource } from "./native-facade-fixtures.ts";
import { FakeNativeSession } from "./native-facade-fake-session.ts";

interface ScheduledRouteTimer {
  readonly cancel: () => void;
  readonly expire: () => void;
  readonly timeoutMs: number;
}

const noop = (): void => undefined;

function deterministicScheduler(): {
  readonly cancellations: () => number;
  readonly scheduler: NativeFacadeRouteScheduler;
  readonly timers: ScheduledRouteTimer[];
} {
  const timers: ScheduledRouteTimer[] = [];
  let cancellationCount = 0;
  const scheduler: NativeFacadeRouteScheduler = {
    schedule(timeoutMs) {
      let resolveExpired: (() => void) | null = null;
      const expired = new Promise<void>((resolve) => {
        resolveExpired = resolve;
      });
      const scheduled = {
        timeoutMs,
        cancel: () => {
          cancellationCount += 1;
        },
        expire: () => {
          resolveExpired?.();
        },
      };
      timers.push(scheduled);
      return { expired, cancel: scheduled.cancel };
    },
  };
  return { cancellations: () => cancellationCount, scheduler, timers };
}

/** Its queue is full, so it takes no signal either. */
class FullNativeSession extends FakeNativeSession {
  signal(): never {
    throw new Error("SYTUI_NAPI_INVALID_STATE: native pending work queue is full (5 > 4)");
  }
}

describe("native facade disposal", () => {
  it.each(["close", "dispose"] as const)(
    "%s ends a start whose session takes no signal",
    async (end) => {
      const session = new FullNativeSession();
      session.delayNextCommit = true;
      const fixture = appFixture("closed");
      const source = directSource({ current: null });
      await source.ready;
      const app = attachNativeFacade(
        fixture.app,
        createNativeFacadeBridge({
          ...source,
          viewport: { columns: 80, rows: 24 },
          sessionFactory: () => session,
          nativeOutputOwnership: "native",
        }),
      );
      const run = app.run().catch((cause: unknown) => cause);
      await Promise.resolve();
      const ended = app[end]();
      session.releaseDelayedCommit();

      await expect(ended).resolves.toMatchObject({ outcome: "closed" });
      await run;
      expect(session.isDisposed()).toBe(true);
      expect(fixture.state()).toBe("closed");
    },
  );

  it("refuses a second run without closing the app that is running", async () => {
    const session = new FakeNativeSession();
    const fixture = appFixture("closed");
    const source = directSource({ current: null });
    await source.ready;
    const app = attachNativeFacade(
      fixture.app,
      createNativeFacadeBridge({
        ...source,
        viewport: { columns: 80, rows: 24 },
        sessionFactory: () => session,
        nativeOutputOwnership: "native",
      }),
    );
    const first = app.run();
    await expect(app.run()).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      message: "an app is already running",
    });
    expect(session.isDisposed()).toBe(false);
    await first;
  });

  it("bounds a never-settling route callback and reports uncertain completion", async () => {
    const callback = Promise.withResolvers<void>();
    const errors: unknown[] = [];
    const { scheduler, timers } = deterministicScheduler();
    const closing = awaitNativeFacadeRoute(
      {
        whenClosed: () => Promise.resolve(),
        whenSettled: () => callback.promise,
      },
      (error: unknown) => errors.push(error),
      { scheduler, timeoutMs: 7 },
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    await Promise.resolve();
    expect(timers.map(({ timeoutMs }) => timeoutMs)).toEqual([7, 7]);
    const settlementTimer = timers.at(1);
    settlementTimer?.expire();

    await expect(closing).resolves.toBe(false);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("callback completion is uncertain");
  });

  it("cancels both route timers after a clean close", async () => {
    const errors: unknown[] = [];
    const { cancellations, scheduler, timers } = deterministicScheduler();
    await expect(
      awaitNativeFacadeRoute(
        {
          whenClosed: () => Promise.resolve(),
          whenSettled: () => Promise.resolve(),
        },
        (error: unknown) => errors.push(error),
        { scheduler, timeoutMs: 11 },
      ),
    ).resolves.toBe(true);

    expect(timers).toHaveLength(2);
    expect(timers.map(({ timeoutMs }) => timeoutMs)).toEqual([11, 11]);
    expect(cancellations()).toBe(2);
    expect(errors).toEqual([]);
  });

  it("disposes native resources without waiting for an unsettled callback", async () => {
    const callback = Promise.withResolvers<void>();
    const disposed: string[] = [];
    const errors: unknown[] = [];
    let released = false;
    const cleanup = detachNativeFacadeResources({
      routeBridge: {
        whenClosed: () => Promise.resolve(),
        whenSettled: () => callback.promise,
      },
      disposeOrchestrator: (): Promise<void> =>
        Promise.resolve().then(() => {
          disposed.push("orchestrator");
          return undefined;
        }),
      disposeSource: (): void => {
        disposed.push("source");
      },
      disposeReconciler: (): void => {
        disposed.push("reconciler");
      },
      disposeSession: (): void => {
        disposed.push("session");
      },
      onError: (error: unknown): void => {
        errors.push(error);
      },
      release: (): void => {
        released = true;
      },
    });

    expect(released).toBe(true);
    await expect(cleanup).resolves.toBeUndefined();
    expect(disposed).toEqual(["orchestrator", "source", "reconciler", "session"]);
    expect(errors).toEqual([]);
    callback.resolve();
  });

  it("continues session disposal when state inspection reporting throws", async () => {
    let disposeCalls = 0;
    await disposeNativeFacadeSession(
      {
        isDisposed: () => {
          throw new Error("state inspection failed");
        },
        dispose: () => {
          disposeCalls += 1;
        },
      },
      () => {
        throw new Error("error observer failed");
      },
    );

    expect(disposeCalls).toBe(1);
  });

  it("runs every disposal phase when synchronous cleanup callbacks throw", async () => {
    const calls: string[] = [];
    const rejectPendingNativeInput = (): void => {
      calls.push("reject-input");
      throw new Error("input rejection failed");
    };
    const clearPendingState = (): void => {
      calls.push("clear-state");
      throw new Error("state cleanup failed");
    };
    const outputFailure = (): unknown => {
      calls.push("output-failure");
      throw new Error("output inspection failed");
    };

    await expect(
      disposeNativeFacadeResources({
        routeBridge: null,
        inputIngressHost: {
          stopNativeInputAdmissions: () => {
            calls.push("stop-input");
            return Promise.reject(new Error("input stop failed"));
          },
        },
        rejectPendingNativeInput,
        abortPreparedRoot: () => {
          calls.push("abort-root");
          return Promise.reject(new Error("root abort failed"));
        },
        clearPendingState,
        tails: [
          () => {
            calls.push("root-tail");
            return Promise.reject(new Error("root tail failed"));
          },
          () => {
            calls.push("background-tail");
            return Promise.resolve();
          },
        ],
        outputTail: () => {
          calls.push("output-tail");
          return Promise.reject(new Error("output tail failed"));
        },
        disposeOrchestrator: () => {
          calls.push("orchestrator");
          return Promise.reject(new Error("orchestrator failed"));
        },
        detachDisposeResources: () => {
          calls.push("detach");
          return Promise.resolve();
        },
        disposeFinalResources: () => {
          calls.push("final");
        },
        outputFailure,
        onError: () => {
          throw new Error("error observer failed");
        },
        setStarted: (started) => {
          calls.push(`started:${String(started)}`);
        },
      }),
    ).rejects.toThrow("native facade disposal failed");

    expect(calls).toEqual([
      "reject-input",
      "stop-input",
      "abort-root",
      "clear-state",
      "root-tail",
      "background-tail",
      "orchestrator",
      "output-tail",
      "output-failure",
      "final",
      "started:false",
    ]);
  });

  it("retains a detached session lease while disposal is still live", async () => {
    vi.useFakeTimers();
    try {
      const callback = Promise.withResolvers<void>();
      let disposeCalls = 0;
      const session = new FakeNativeSession();
      const disposeSession = session.dispose.bind(session);
      let disposeAction = noop;
      session.dispose = (): void => {
        disposeCalls += 1;
        disposeAction();
      };
      const owner = {};
      let leaseReleaseCalls = 0;
      const leaseRelease = acquireNativeSessionLease(session);
      registerNativeSessionLease(
        owner,
        () => {
          leaseReleaseCalls += 1;
          leaseRelease();
        },
        true,
      );
      deferNativeSessionLeaseUntilDisposed(owner, session);
      const errors: unknown[] = [];
      const cleanup = detachNativeFacadeResources({
        routeBridge: {
          whenClosed: () => Promise.resolve(),
          whenSettled: () => callback.promise,
        },
        disposeSource: (): void => undefined,
        disposeReconciler: (): void => undefined,
        disposeSession: async (): Promise<void> => {
          const disposed = disposeNativeFacadeSession(session, (error) => errors.push(error));
          await expect(disposed).resolves.toBe(false);
        },
        onError: (error: unknown): void => {
          errors.push(error);
        },
        release: (): void => undefined,
      });

      await expect(cleanup).resolves.toBeUndefined();
      expect(disposeCalls).toBe(1);
      expect(session.isDisposed()).toBe(false);
      markNativeSessionHostClosed(owner);
      expect(leaseReleaseCalls).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(() => acquireNativeSessionLease(session)).toThrow(/already attached/u);
      expect(errors).toHaveLength(1);
      expect(String(errors[0])).toContain("remained active after disposal");

      disposeAction = disposeSession;
      session.dispose();
      expect(session.isDisposed()).toBe(true);
      const replacementRelease = acquireNativeSessionLease(session);
      expect(leaseReleaseCalls).toBe(1);
      replacementRelease();
      callback.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains a run-owned session lease when host closure precedes disposal", async () => {
    vi.useFakeTimers();
    try {
      const session = new FakeNativeSession();
      const disposeSession = session.dispose.bind(session);
      const disposalFailure = new Error("native disposal failed");
      let disposeAction: () => void = () => {
        throw disposalFailure;
      };
      session.dispose = (): void => {
        disposeAction();
      };
      const fixture = appFixture("closed");
      const source = directSource({ current: null });
      await source.ready;
      const bridge = createNativeFacadeBridge({
        ...source,
        viewport: { columns: 80, rows: 24 },
        sessionFactory: () => session,
        nativeOutputOwnership: "native",
      });
      const app = attachNativeFacade(fixture.app, bridge);

      const receipt = await app.run();
      expect(receipt.close.outcome).toBe("failed");
      expect(session.isDisposed()).toBe(false);
      expect(() => acquireNativeSessionLease(session)).toThrow(/already attached/u);

      disposeAction = disposeSession;
      session.dispose();

      const replacementRelease = acquireNativeSessionLease(session);
      replacementRelease();
      expect(session.isDisposed()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
