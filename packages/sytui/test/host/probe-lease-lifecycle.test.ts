import { describe, expect, it } from "vitest";
import {
  CapabilityLedger,
  ProbeBroker,
  type ProbeLeaseContext,
  type ProbeParserLeaseToken,
  type ProbeReplyReceipt,
} from "../../src/host/index.ts";
import {
  deferred,
  lifecycleScheduler,
  lifecycleTimeout,
  settleMicrotasks,
  oversizedPrivateCause,
  assertRedactedError,
  captureProbeError,
  createHarness,
  capabilityProbe,
  currentContext,
  requireValue,
  activeProbe,
  reply,
} from "./probe-support.ts";

describe("SyTUI capability probe broker lease lifecycle", () => {
  it("defers optional probes until the first usable frame", async () => {
    const harness = createHarness();

    await expect(harness.broker.start(capabilityProbe(), 1)).resolves.toMatchObject({
      outcome: "deferred",
      leaseId: null,
    });
    expect(harness.contexts).toEqual([]);
    expect(harness.queries).toEqual([]);
  });

  it("holds one exclusive parser lease from query through completion", async () => {
    const harness = createHarness();
    expect(harness.broker.markFirstUsableFrame("1")).toBe("ready");

    const started = await harness.broker.start(capabilityProbe(), 1);
    await expect(harness.broker.start(capabilityProbe("mouse"), 1)).resolves.toMatchObject({
      outcome: "busy",
    });
    expect(started.outcome).toBe("started");
    expect(harness.calls).toEqual([`acquire:${started.leaseId}`, `send:${started.leaseId}`]);

    await harness.broker.handleReply(reply(currentContext(harness)));
    expect(harness.calls).toEqual([
      `acquire:${started.leaseId}`,
      `send:${started.leaseId}`,
      `release:${started.leaseId}`,
    ]);
  });

  it("reserves parser ownership while an asynchronous lease is pending", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const first = broker.start(capabilityProbe(), 1);
    await expect(broker.start(capabilityProbe("mouse"), 1)).resolves.toMatchObject({
      outcome: "busy",
    });
    expect(contexts).toHaveLength(1);
    const context = currentContext({
      ledger,
      broker,
      contexts,
      queries: [],
      calls: [],
    });
    pendingLease.resolve({ ...context, release: () => undefined });

    await expect(first).resolves.toMatchObject({ outcome: "started", leaseId: context.leaseId });
  });

  it("invalidates a pending lease on route change and releases it once", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    let changedCompleted = false;
    const changed = broker.beginRoute("next-route", "2", "0", 2).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingLease.resolve({
      ...context,
      release() {
        releaseCount += 1;
      },
    });

    await expect(changed).resolves.toMatchObject({ routeGeneration: "2", active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
    expect(broker.snapshot.active).toBeNull();
  });

  it("waits for a pending lease before completing an epoch transition", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    let changedCompleted = false;
    const changed = broker.beginEpoch("5", 2).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingLease.resolve({
      ...context,
      release() {
        releaseCount += 1;
      },
    });

    await expect(changed).resolves.toMatchObject({ epoch: "5", active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
    expect(broker.snapshot.active).toBeNull();
  });

  it("invalidates a pending lease on close and releases it once", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    let closeCompleted = false;
    const closed = broker.close().then((snapshot) => {
      closeCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(closeCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingLease.resolve({
      ...context,
      release() {
        releaseCount += 1;
      },
    });

    await expect(closed).resolves.toMatchObject({ closed: true, active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
    expect(broker.snapshot.active).toBeNull();
  });

  it("waits for an in-flight query send before completing a route transition", async () => {
    const pendingSend = deferred<void>();
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releaseCount += 1;
            },
          };
        },
      },
      querySink: { send: () => pendingSend.promise },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    expect(broker.snapshot.active).not.toBeNull();

    let changedCompleted = false;
    const changed = broker.beginRoute("next-route", "2", "0", 2).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingSend.resolve();

    await expect(changed).resolves.toMatchObject({ routeGeneration: "2", active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
  });

  it("quarantines replies emitted while a probe query is still sending", async () => {
    const pendingSend = deferred<void>();
    const brokerRef: { value: ProbeBroker | null } = { value: null };
    let earlyReply: Promise<ProbeReplyReceipt> | null = null;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return { ...context, release() {} };
        },
      },
      querySink: {
        send(_query, context) {
          const current = requireValue(brokerRef.value, "missing probe broker");
          earlyReply = current.handleReply(reply(context));
          return pendingSend.promise;
        },
      },
    });
    brokerRef.value = broker;
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    await expect(requireValue(earlyReply, "missing early reply")).resolves.toMatchObject({
      outcome: "quarantined",
      reason: "no-active-probe",
      feature: "osc-8",
    });
    expect(broker.snapshot.active).toMatchObject({ phase: "sending", replyCount: 0 });

    pendingSend.resolve();
    await expect(starting).resolves.toMatchObject({ outcome: "started" });
    await broker.close();
  });

  it("fails closed on a bounded stalled acquire and releases a late lease exactly once", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const lifecycle = lifecycleScheduler();
    const contexts: ProbeLeaseContext[] = [];
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 0).resolve();

    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(broker.snapshot).toMatchObject({ cleanupState: "uncertain", closed: true });
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });

    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });
    pendingLease.resolve({
      ...context,
      release() {
        releases += 1;
      },
    });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds a late release after a stalled acquire without releasing twice", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const pendingRelease = deferred<void>();
    const lifecycle = lifecycleScheduler();
    const contexts: ProbeLeaseContext[] = [];
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 0).resolve();
    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });

    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });
    pendingLease.resolve({
      ...context,
      release() {
        releases += 1;
        return pendingRelease.promise;
      },
    });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(broker.snapshot).toMatchObject({ cleanupPending: true, cleanupState: "uncertain" });

    lifecycleTimeout(lifecycle, 0).resolve();
    await settleMicrotasks();
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(1);

    pendingRelease.resolve();
    await settleMicrotasks();
    await settleMicrotasks();
    expect(broker.snapshot).toMatchObject({ cleanupPending: false, cleanupState: "uncertain" });
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds a route transition during a stalled send without releasing the lease early", async () => {
    const lifecycle = lifecycleScheduler();
    const pendingSend = deferred<void>();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
            },
          };
        },
      },
      querySink: { send: () => pendingSend.promise },
    });
    broker.markFirstUsableFrame("1");
    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    const changing = broker.beginRoute("next-route", "2", "0", 2);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 1).resolve();

    await expect(changing).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(0);
    expect(broker.snapshot).toMatchObject({ cleanupState: "uncertain", closed: true });

    pendingSend.resolve();
    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds late release after a transition times out a pending send", async () => {
    const lifecycle = lifecycleScheduler();
    const pendingSend = deferred<void>();
    const pendingRelease = deferred<void>();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => pendingSend.promise },
    });
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    const changing = broker.beginEpoch("5", 2);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 1).resolve();

    await expect(changing).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(0);

    pendingSend.resolve();
    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);

    lifecycleTimeout(lifecycle, 0).resolve();
    await settleMicrotasks();
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(1);

    pendingRelease.resolve();
    await settleMicrotasks();
    expect(broker.snapshot).toMatchObject({ cleanupPending: false, cleanupState: "uncertain" });
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds a stalled lease release and keeps the uncertain cleanup visible", async () => {
    const lifecycle = lifecycleScheduler();
    const pendingRelease = deferred<void>();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = activeProbe(broker);
    const resolving = broker.handleReply(
      reply({
        leaseId: context.leaseId,
        probeId: context.probeId,
        feature: context.feature,
        route: "terminal-route",
        routeGeneration: context.routeGeneration,
        epoch: context.epoch,
      }),
    );
    const closing = broker.close();
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 0).resolve();

    await expect(resolving).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    await expect(closing).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(1);
    expect(broker.snapshot.cleanupState).toBe("uncertain");

    pendingRelease.resolve();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("propagates a fatal lease restoration error through the transition tail", async () => {
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              throw new Error("lease restore failed");
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);

    await expect(broker.beginRoute("next-route", "2", "0", 2)).rejects.toMatchObject({
      code: "SYTUI_PROBE_LEASE_FAILURE",
    });
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LEASE_FAILURE" });
    expect(broker.snapshot.cleanupState).toBe("failed");
  });

  it("propagates one redacted cleanup failure to overlapping transition and close callers", async () => {
    const pendingRelease = deferred<void>();
    const privateValue = oversizedPrivateCause();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);

    const changing = captureProbeError(() => broker.beginRoute("next-route", "2", "0", 2));
    const closing = captureProbeError(() => broker.close());
    await settleMicrotasks();
    expect(releases).toBe(1);

    pendingRelease.reject(new Error(privateValue));
    const [transitionError, closeError] = await Promise.all([changing, closing]);
    expect(closeError).toBe(transitionError);
    expect(transitionError.code).toBe("SYTUI_PROBE_LEASE_FAILURE");
    assertRedactedError(transitionError, privateValue);
    expect(broker.snapshot).toMatchObject({ cleanupPending: false, cleanupState: "failed" });
  });

  it("does not commit a reply when close joins an in-flight settlement", async () => {
    const pendingRelease = deferred<void>();
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const contexts: ProbeLeaseContext[] = [];
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return {
            ...context,
            release() {
              releaseCount += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    const resolving = broker.handleReply(reply(context));
    let closeCompleted = false;
    const closed = broker.close().then((snapshot) => {
      closeCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(closeCompleted).toBe(false);
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");

    pendingRelease.resolve();

    await expect(resolving).resolves.toMatchObject({ outcome: "quarantined", state: null });
    await expect(closed).resolves.toMatchObject({ closed: true, active: null });
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("does not commit a reply when an epoch change joins settlement", async () => {
    const pendingRelease = deferred<void>();
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const contexts: ProbeLeaseContext[] = [];
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return {
            ...context,
            release() {
              releaseCount += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    const resolving = broker.handleReply(reply(context));
    let changedCompleted = false;
    const changed = broker.beginEpoch("5", 3).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");

    pendingRelease.resolve();

    await expect(resolving).resolves.toMatchObject({ outcome: "quarantined", state: null });
    await expect(changed).resolves.toMatchObject({ epoch: "5", active: null });
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });
});
