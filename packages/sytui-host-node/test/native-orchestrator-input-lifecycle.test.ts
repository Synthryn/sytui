import { describe, expect, it } from "vitest";
import { standaloneInputFixture } from "./native-orchestrator-fixtures.ts";

function missingNativeOrchestrator(): never {
  throw new Error("orchestrator missing");
}

describe("native orchestrator input lifecycle", () => {
  it.each([
    { kind: "records", recovery: false },
    { kind: "records", recovery: true },
    { kind: "semantic", recovery: false },
    { kind: "semantic", recovery: true },
  ] as const)(
    "delivers positive-admission standalone $kind input with recovery=$recovery",
    async ({ kind, recovery }) => {
      const fixture = standaloneInputFixture(kind, recovery);
      await fixture.orchestrator.flush();
      fixture.enqueueAfterFlush();
      await fixture.orchestrator.whenIdle();
      expect(fixture.seen).toEqual([kind]);
      await fixture.orchestrator.disposeAsync();
    },
  );

  it.each(["records", "semantic"] as const)(
    "rejects %s callback self-disposal after a yield with a shutdown remedy",
    async (kind) => {
      const finished = Promise.withResolvers<void>();
      let dispose: () => Promise<void> = missingNativeOrchestrator;
      const fixture = standaloneInputFixture(kind, false, async () => {
        await Promise.resolve();
        const disposing = dispose();
        await expect(disposing).rejects.toMatchObject({
          code: "SYTUI_NATIVE_INPUT_DISPOSAL_REENTRANT",
        });
        await expect(disposing).rejects.toThrow("await disposeAsync outside the input callback");
        finished.resolve();
      });
      dispose = () => fixture.orchestrator.disposeAsync();
      await fixture.orchestrator.flush();
      fixture.enqueueAfterFlush();
      await finished.promise;
      expect(fixture.orchestrator.closed).toBe(false);
      await fixture.orchestrator.whenIdle();
      await fixture.orchestrator.disposeAsync();
    },
  );

  it("registers synchronous callback ownership before reentrant shutdown", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let shutdown: () => void = missingNativeOrchestrator;
    const retained: boolean[] = [];
    const fixture = standaloneInputFixture("records", false, () => {
      shutdown();
      entered.resolve();
      return release.promise;
    });
    shutdown = () => {
      fixture.orchestrator.dispose();
      retained.push(
        fixture.source.disposed,
        fixture.session.isDisposed(),
        fixture.reconcilerDispose.mock.calls.length !== 0,
      );
    };
    await fixture.orchestrator.flush();
    fixture.enqueueAfterFlush();
    await entered.promise;
    try {
      expect(retained).toEqual([false, false, false]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(fixture.session.isDisposed()).toBe(false);
      expect(fixture.source.disposed).toBe(false);
      expect(fixture.reconcilerDispose).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await fixture.orchestrator.disposeAsync();
    }
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.reconcilerDispose).toHaveBeenCalledOnce();
  });

  it.each([
    { sessionOwnership: "app", expectedDisposals: 1 },
    { sessionOwnership: "caller", expectedDisposals: 0 },
  ] as const)(
    "stops admission while retaining $sessionOwnership-owned resources until external shutdown joins input",
    async ({ sessionOwnership, expectedDisposals }) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const fixture = standaloneInputFixture(
        "records",
        false,
        () => {
          entered.resolve();
          return release.promise;
        },
        sessionOwnership,
      );
      await fixture.orchestrator.flush();
      fixture.enqueueAfterFlush();
      await entered.promise;
      const disposing = fixture.orchestrator.disposeAsync();
      fixture.enqueueAfterFlush();
      await new Promise<void>((resolve) => setImmediate(resolve));
      try {
        expect(fixture.session.isDisposed()).toBe(false);
        expect(fixture.source.disposed).toBe(false);
        expect(fixture.reconcilerDispose).not.toHaveBeenCalled();
        expect(fixture.seen).toEqual(["records"]);
      } finally {
        release.resolve();
        await disposing;
      }
      expect(fixture.disposeCalls()).toBe(expectedDisposals);
      expect(fixture.source.disposed).toBe(true);
      expect(fixture.reconcilerDispose).toHaveBeenCalledOnce();
    },
  );

  it("joins standalone input before releasing resources and retains its failure identity", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failure = new Error("input callback failed during disposal");
    const fixture = standaloneInputFixture("records", false, () => {
      entered.resolve();
      return release.promise;
    });
    await fixture.orchestrator.flush();
    fixture.enqueueAfterFlush();
    await entered.promise;
    const disposing = fixture.orchestrator.disposeAsync();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fixture.source.disposed).toBe(false);
    expect(fixture.session.isDisposed()).toBe(false);
    expect(fixture.reconcilerDispose).not.toHaveBeenCalled();
    release.reject(failure);
    await expect(disposing).rejects.toBe(failure);
    expect(fixture.source.disposed).toBe(true);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.reconcilerDispose).toHaveBeenCalledOnce();
  });
});
