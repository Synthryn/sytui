import { describe, expect, it } from "vitest";

import {
  awaitNativeFacadeRoute,
  detachNativeFacadeResources,
  type NativeFacadeRouteScheduler,
} from "../src/native-facade-disposal.ts";

interface ScheduledRouteTimer {
  readonly cancel: () => void;
  readonly expire: () => void;
  readonly timeoutMs: number;
}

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

describe("native facade disposal", () => {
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
    expect(settlementTimer).toBeDefined();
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
});
