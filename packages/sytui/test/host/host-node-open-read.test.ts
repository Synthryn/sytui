import { setImmediate as drainMicrotasks } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  ESC,
  StalledInputDecoder,
  CountingInputDecoder,
  queuedHandleReads,
  queuedHandleReadFactories,
  oneInputThen,
  deadlineScheduler,
  publicErrorDiagnostics,
  route,
  createHarness,
  transaction,
} from "./host-node-harness.ts";
import { type TerminalTransaction } from "../../src/spec/index.ts";
import {
  TerminalInputDecoder,
  NodeTerminalHostError,
  type NodeHostTeardownScheduler,
  type NodeHostReadReceipt,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHandleReadResult,
  type ProbeBrokerSnapshot,
  type SessionCloseReport,
} from "../../src/host/index.ts";
import { frame } from "./host-frame-fixture.ts";

describe("SyTUI Node host", () => {
  it("opens and closes a control-free route without a POSIX plan", async () => {
    const harness = createHarness({ plainRoute: true });

    await expect(harness.host.open()).resolves.toMatchObject({
      state: "active",
      acceptedRoute: {
        kind: "plain",
        open: { kind: "open-plain" },
        teardown: { kind: "close-plain-handle" },
      },
    });
    expect(harness.openPlans).toEqual([
      {
        kind: "open-plain",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
        profile: { kind: "plain", revision: "0.1" },
      },
    ]);

    await expect(harness.host.close()).resolves.toMatchObject({
      outcome: "closed",
      issues: [],
    });
    expect(harness.closePlans).toEqual([
      {
        kind: "close-plain-handle",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
      },
    ]);
  });

  it("flushes one Escape after the parser deadline without leaking its timer", async () => {
    const deadline = Promise.withResolvers<void>();
    const followup = Promise.withResolvers<NodeTerminalHandleReadResult>();
    let readCalls = 0;
    let cancellations = 0;
    let now = 10;
    const scheduled: number[] = [];
    const handleRead = oneInputThen(followup.promise);
    const harness = createHarness({
      parser: new TerminalInputDecoder({
        limits: { standaloneEscapeTimeoutMs: 10 },
        routeGeneration: route().routeGeneration,
      }),
      handleRead: () => {
        readCalls += 1;
        return handleRead();
      },
      scheduler: deadlineScheduler(
        deadline.promise,
        (timeoutMs) => scheduled.push(timeoutMs),
        () => {
          cancellations += 1;
        },
      ),
      clockNow: () => now,
    });
    await harness.host.open();

    const read = harness.host.read();
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
    expect(readCalls).toBe(2);
    expect(scheduled).toEqual([10]);
    now = 20;
    deadline.resolve(undefined);

    await expect(read).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "key", key: "Escape", modifiers: [] }],
      error: null,
    });
    expect(cancellations).toBe(1);

    followup.resolve({ outcome: "eof" });
    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("owns injected boundaries without releasing interrupted paste tails", async () => {
    const harness = createHarness({
      reads: [
        { outcome: "input", input: `stale${ESC}[201~` },
        { outcome: "input", input: "a" },
        { outcome: "resize", columns: 100, rows: 30 },
        { outcome: "eof" },
      ],
    });
    const firstOpen = harness.host.open();
    const duplicateOpen = harness.host.open();

    expect(duplicateOpen).toBe(firstOpen);
    await expect(firstOpen).resolves.toMatchObject({ state: "active" });
    expect(harness.openPlans).toHaveLength(1);
    expect(harness.session.feedInput(`${ESC}[200~old`, { atMs: 9 })).toEqual([]);
    expect(harness.session.resize(80, 24, 10)).toMatchObject([{ type: "resize" }]);
    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "events", events: [] });
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a", routeGeneration: "1" }],
      error: null,
    });
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "resize", columns: 100, rows: 30, routeGeneration: "1" }],
    });
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "eof",
      events: [{ type: "eof", routeGeneration: "1" }],
    });
    expect(harness.host.resize(120, 40)).toEqual([
      { type: "resize", columns: 120, rows: 40, routeGeneration: "1" },
    ]);

    const output = transaction(harness);
    const writeReceipt = await harness.host.write(output);
    expect(writeReceipt).toMatchObject({
      probeError: null,
      probeReadiness: "ready",
      session: { outcome: "completed", acceptedByteOffset: harness.written.length },
    });
    expect(harness.written).toEqual([]);

    const firstClose = harness.host.close();
    const duplicateClose = harness.host.close();
    expect(duplicateClose).toBe(firstClose);
    await expect(firstClose).resolves.toMatchObject({
      outcome: "closed",
      issues: [],
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "completed" },
      ],
    });
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);
    expect(harness.closePlans).toEqual([
      {
        kind: "close-posix-tty-handle",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
      },
    ]);
    expect(harness.calls).toContain("mode:set:raw:disabled");
  });

  it("refuses route mismatch before mutating a terminal boundary", async () => {
    const harness = createHarness({ sessionRouteGeneration: "2" });

    await expect(harness.host.open()).rejects.toMatchObject({
      code: "SYTUI_HOST_ROUTE_MISMATCH",
    });
    expect(harness.host.snapshot).toMatchObject({ state: "new", acceptedRoute: null });
    expect(harness.openPlans).toEqual([]);
    expect(harness.calls).toEqual([]);
    expect(harness.teardownOrder).toEqual([]);
  });

  it("invalidates a delayed open and closes the acquired handle exactly once", async () => {
    const handleOpen = Promise.withResolvers<NodeTerminalHandleOpenResult>();
    let handleCloseCalls = 0;
    const harness = createHarness({
      handleOpen: () => handleOpen.promise,
      handleClose: () => {
        handleCloseCalls += 1;
        return { outcome: "closed" };
      },
    });
    const open = harness.host.open().then(
      () => Object.freeze({ outcome: "resolved" as const }),
      (error: unknown) => Object.freeze({ outcome: "rejected" as const, error }),
    );
    await Promise.resolve();
    expect(harness.openPlans).toHaveLength(1);

    const close = harness.host.close();
    handleOpen.resolve({ outcome: "opened" });

    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    await expect(open).resolves.toMatchObject({
      outcome: "rejected",
      error: { code: "SYTUI_HOST_OPEN_FAILURE" },
    });
    expect(handleCloseCalls).toBe(1);
    expect(harness.closePlans).toHaveLength(1);
    expect(harness.host.snapshot.state).toBe("closed");
    await harness.host.close();
    expect(handleCloseCalls).toBe(1);
  });

  it("settles close at its deadline and retires a handle acquired afterward", async () => {
    const handleOpen = Promise.withResolvers<NodeTerminalHandleOpenResult>();
    const expiration = Promise.withResolvers<void>();
    let handleCloseCalls = 0;
    const harness = createHarness({
      handleOpen: () => handleOpen.promise,
      handleClose: () => {
        handleCloseCalls += 1;
        return { outcome: "closed" };
      },
      scheduler: {
        schedule() {
          return { expired: expiration.promise, cancel: () => undefined };
        },
      },
    });
    const open = harness.host.open().then(
      () => Object.freeze({ outcome: "resolved" as const }),
      (error: unknown) => Object.freeze({ outcome: "rejected" as const, error }),
    );
    await Promise.resolve();

    const close = harness.host.close();
    await Promise.resolve();
    await Promise.resolve();
    expiration.resolve(undefined);

    await expect(close).resolves.toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "uncertain" },
        { stage: "handle", outcome: "uncertain" },
      ],
    });
    await expect(open).resolves.toMatchObject({ outcome: "rejected" });
    expect(handleCloseCalls).toBe(0);

    handleOpen.resolve({ outcome: "opened" });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(handleCloseCalls).toBe(1);
    expect(harness.host.snapshot.state).toBe("closed");
  });

  it("retires attempted handle ownership when open throws after allocation", async () => {
    let partialAllocation = false;
    let handleCloseCalls = 0;
    const harness = createHarness({
      handleOpen() {
        partialAllocation = true;
        throw new Error("injected partial allocation failure");
      },
      handleClose() {
        handleCloseCalls += 1;
        partialAllocation = false;
        return { outcome: "closed" };
      },
    });

    await expect(harness.host.open()).rejects.toMatchObject({ code: "SYTUI_HOST_OPEN_FAILURE" });
    expect(partialAllocation).toBe(false);
    expect(handleCloseCalls).toBe(1);
    await expect(harness.host.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(handleCloseCalls).toBe(1);
    expect(harness.host.snapshot.state).toBe("closed");
  });

  it("serializes reads, latches EOF, and preserves invocation order", async () => {
    const firstRead = Promise.withResolvers<NodeTerminalHandleReadResult>();
    const secondRead = Promise.withResolvers<NodeTerminalHandleReadResult>();
    const harness = createHarness({
      handleRead: queuedHandleReads([firstRead.promise, secondRead.promise]),
    });
    await harness.host.open();

    const first = harness.host.read();
    const second = harness.host.read();
    await drainMicrotasks();
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    firstRead.resolve({ outcome: "input", input: "a" });
    await expect(first).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    await Promise.resolve();
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);

    secondRead.resolve({ outcome: "eof" });
    const eof = await second;
    expect(eof).toMatchObject({ outcome: "eof", events: [{ type: "eof" }] });
    await expect(harness.host.read()).resolves.toBe(eof);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("drains a byte-limited burst before requesting another handle read", async () => {
    const burst = new TextEncoder().encode("a".repeat(65_537));
    const harness = createHarness({
      maxInputBytes: 65_536,
      reads: [{ outcome: "input", input: burst }, { outcome: "eof" }],
    });
    await harness.host.open();

    const first = await harness.host.read();
    expect(first).toMatchObject({ outcome: "events", error: null });
    expect(first.events).toEqual([
      { type: "text", text: "a".repeat(65_536), routeGeneration: "1" },
    ]);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    const second = await harness.host.read();
    expect(second).toEqual({
      outcome: "events",
      events: [{ type: "text", text: "a", routeGeneration: "1" }],
      error: null,
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "eof",
      events: [{ type: "eof", routeGeneration: "1" }],
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("rejects a clock rollback without losing pending input or spinning", async () => {
    let clockNow = 10;
    const harness = createHarness({
      clockNow: () => clockNow,
      maxInputBytes: 1,
      reads: [{ outcome: "input", input: "ab" }, { outcome: "eof" }],
    });
    await harness.host.open();

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    clockNow = 9;
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_CLOCK_INVALID" },
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    clockNow = 11;
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "b" }],
    });
    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("retains a resolved input when the clock rolls back before parsing it", async () => {
    let clockNow = 10;
    const handleCalls: number[] = [];
    const harness = createHarness({
      clockNow: () => clockNow,
      handleRead: queuedHandleReadFactories([
        () => {
          handleCalls.push(1);
          clockNow = 9;
          return { outcome: "input", input: "a" };
        },
        () => {
          handleCalls.push(1);
          return { outcome: "eof" };
        },
      ]),
    });
    await harness.host.open();
    harness.host.resize(2, 1);

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_CLOCK_INVALID" },
    });
    expect(handleCalls).toHaveLength(1);

    clockNow = 11;
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("does not duplicate a pending read after a deadline clock rollback", async () => {
    let clockNow = 10;
    const followup = Promise.withResolvers<NodeTerminalHandleReadResult>();
    const handleCalls: number[] = [];
    const harness = createHarness({
      clockNow: () => clockNow,
      sequenceTimeoutMs: 10,
      handleRead: queuedHandleReadFactories([
        () => {
          handleCalls.push(1);
          return { outcome: "input", input: `${ESC}[` };
        },
        () => {
          handleCalls.push(1);
          clockNow = 9;
          return followup.promise;
        },
      ]),
    });
    await harness.host.open();

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_CLOCK_INVALID" },
    });
    expect(handleCalls).toHaveLength(2);

    clockNow = 11;
    const retry = harness.host.read();
    await Promise.resolve();
    expect(handleCalls).toHaveLength(2);
    followup.resolve({ outcome: "eof" });
    await expect(retry).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("stops when a parser returns an unchanged remainder without events", async () => {
    const harness = createHarness({
      parser: new StalledInputDecoder(),
      reads: [{ outcome: "input", input: "a" }],
    });
    await harness.host.open();

    await expect(harness.host.read()).resolves.toEqual({
      outcome: "events",
      events: [],
      error: null,
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);
    await harness.host.close();
  });

  it("drains string reads in bounded UTF-8 chunks", async () => {
    const input = "🙂a!".repeat(40);
    const harness = createHarness({
      maxInputBytes: 3,
      reads: [{ outcome: "input", input }, { outcome: "eof" }],
    });
    await harness.host.open();

    const chunks = Math.ceil(new TextEncoder().encode(input).byteLength / 3);
    const receipts: NodeHostReadReceipt[] = [];
    for (let index = 0; index < chunks; index += 1) {
      receipts.push(await harness.host.read());
    }

    const events = receipts.flatMap((receipt) => receipt.events);
    expect(
      events
        .filter((event) => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe(input);
    expect(events.filter((event) => event.type === "error")).toEqual([]);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("drains event-limited parser bursts without dropping pending events", async () => {
    const burst = `${ESC}[A`.repeat(8);
    const harness = createHarness({
      maxEventsPerFeed: 2,
      reads: [{ outcome: "input", input: burst }, { outcome: "eof" }],
    });
    await harness.host.open();

    const receipts: NodeHostReadReceipt[] = [];
    for (let index = 0; index < 8; index += 1) receipts.push(await harness.host.read());

    const events = receipts.flatMap((receipt) => receipt.events);
    expect(events.filter((event) => event.type === "key")).toHaveLength(8);
    expect(events.filter((event) => event.type === "error")).not.toHaveLength(0);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("settles an active handle read on close and records unconfirmed late cleanup", async () => {
    const delayedRead = Promise.withResolvers<NodeTerminalHandleReadResult>();
    const harness = createHarness({ handleRead: () => delayedRead.promise });
    await harness.host.open();

    const read = harness.host.read();
    await Promise.resolve();
    const close = await harness.host.close();

    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      events: [],
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    expect(close).toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "uncertain" },
      ],
      issues: [
        {
          stage: "handle",
          outcome: "uncertain",
          error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
        },
      ],
    });

    delayedRead.resolve({ outcome: "input", input: "late" });
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.host.snapshot.lateTeardownIssues).toMatchObject([
      {
        stage: "handle",
        outcome: "uncertain",
        error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
      },
    ]);
  });

  it("fences a delayed handle read and rejects new reads during explicit close", async () => {
    const delayedRead = Promise.withResolvers<NodeTerminalHandleReadResult>();
    let handleReads = 0;
    const parser = new CountingInputDecoder();
    const harness = createHarness({
      parser,
      handleRead: () => {
        handleReads += 1;
        return delayedRead.promise;
      },
    });
    await harness.host.open();

    const read = harness.host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(handleReads).toBe(1);

    const close = harness.host.close();
    await expect(harness.host.read()).rejects.toBeInstanceOf(NodeTerminalHostError);
    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      events: [],
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    const closeReport = await close;
    expect(closeReport.outcome).toBe("uncertain");
    expect(closeReport.steps).toContainEqual({ stage: "handle", outcome: "uncertain" });

    delayedRead.resolve({ outcome: "input", input: "late" });
    await drainMicrotasks();
    expect(parser.feedCalls).toBe(0);
    expect(harness.host.snapshot.lateTeardownIssues).toMatchObject([
      { stage: "handle", outcome: "uncertain" },
    ]);
  });

  it("serializes transaction validation with writer acceptance", async () => {
    const harness = createHarness();
    await harness.host.open();
    const firstFrame = frame("1", "hi");
    const secondFrame = frame("2", "ho");
    const first = transaction(harness, {
      transactionId: "1",
      targetFrame: firstFrame,
    });
    const second = transaction(harness, {
      transactionId: "2",
      targetFrame: secondFrame,
    });

    const receipts = await Promise.all([harness.host.write(first), harness.host.write(second)]);
    expect(receipts.map((receipt) => receipt.session.outcome)).toEqual(["completed", "completed"]);
    expect(harness.session.snapshot.baselineFrameId).toBe("2");
    await harness.host.close();
  });

  it("rejects stale route, capability, mode, and writer evidence before send", async () => {
    const harness = createHarness();
    await harness.host.open();

    const staleRoute = transaction(harness, {
      transactionId: "1",
      routeEvidence: { ...harness.route, observedAt: "2" },
    });
    await expect(harness.host.write(staleRoute)).rejects.toMatchObject({
      code: "SYTUI_HOST_ROUTE_MISMATCH",
    });
    expect(harness.written).toEqual([]);

    harness.capabilities.observe({
      feature: "osc8",
      state: "observed",
      source: "terminfo",
      route: harness.route.routeId,
      routeGeneration: harness.route.routeGeneration,
      observedAt: "2",
    });
    const incompleteCapabilities = transaction(harness, {
      transactionId: "2",
      capabilitySnapshot: { routeGeneration: harness.route.routeGeneration, evidence: [] },
    });
    await expect(harness.host.write(incompleteCapabilities)).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    expect(harness.written).toEqual([]);

    const staleMode = transaction(harness, { transactionId: "3" });
    await harness.session.acquireMode("cursor");
    await expect(harness.host.write(staleMode)).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    expect(harness.written).toEqual([]);

    const firstFrame = frame("4", "hi");
    await harness.host.write(transaction(harness, { transactionId: "4", targetFrame: firstFrame }));
    const acceptedBytes = harness.written.length;

    const fresh = transaction(harness, {
      transactionId: "5",
      targetFrame: frame("5", "hu"),
    });
    const activeWriter: TerminalTransaction = { ...fresh, writerState: "writing" };
    await expect(harness.host.write(activeWriter)).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    expect(harness.written).toHaveLength(acceptedBytes);
    await harness.host.close();
  });

  it("uses one teardown deadline and records late cleanup failures", async () => {
    const secret = "api_key=late-test-secret";
    const expiration = Promise.withResolvers<void>();
    const probeClose = Promise.withResolvers<ProbeBrokerSnapshot>();
    const sessionClose = Promise.withResolvers<SessionCloseReport>();
    const handleClose = Promise.withResolvers<NodeTerminalHandleCloseResult>();
    const scheduled: number[] = [];
    let cancellations = 0;
    const scheduler: NodeHostTeardownScheduler = {
      schedule(timeoutMs) {
        scheduled.push(timeoutMs);
        return {
          expired: expiration.promise,
          cancel() {
            cancellations += 1;
          },
        };
      },
    };
    const harness = createHarness({
      scheduler,
      probeClose: () => probeClose.promise,
      sessionClose: () => sessionClose.promise,
      handleClose: () => handleClose.promise,
    });
    await harness.host.open();

    const close = harness.host.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.teardownOrder).toEqual(["probes"]);
    expiration.resolve(undefined);

    await expect(close).resolves.toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "uncertain" },
        { stage: "session", outcome: "uncertain" },
        { stage: "handle", outcome: "uncertain" },
      ],
      issues: [
        { error: { code: "SYTUI_HOST_TEARDOWN_TIMEOUT" } },
        { error: { code: "SYTUI_HOST_TEARDOWN_TIMEOUT" } },
        { error: { code: "SYTUI_HOST_TEARDOWN_TIMEOUT" } },
      ],
    });
    expect(scheduled).toEqual([100]);
    expect(cancellations).toBe(1);
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);

    probeClose.reject(new Error("late probe failure"));
    sessionClose.reject(new Error("late session failure"));
    handleClose.resolve({ outcome: "uncertain", reason: secret });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const lateStages = harness.host.snapshot.lateTeardownIssues.map((issue) => issue.stage);
    expect(lateStages).toHaveLength(3);
    expect(lateStages).toContain("handle");
    expect(lateStages).toContain("probes");
    expect(lateStages).toContain("session");
    const lateDiagnostics = harness.host.snapshot.lateTeardownIssues.flatMap((issue) =>
      publicErrorDiagnostics(issue.error),
    );
    expect(lateDiagnostics.join(" ")).not.toContain(secret);
    expect(lateDiagnostics.join(" ")).not.toContain("late-test-secret");
  });
});
