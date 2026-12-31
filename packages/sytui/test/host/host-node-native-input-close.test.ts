import { setImmediate as drainMicrotasks } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  NEVER,
  ESC,
  required,
  CountingInputDecoder,
  injectedSessionCloseReport,
  injectedProbeCloseSnapshot,
  injectedActiveProbeSnapshot,
  oversizedSessionErrorCloseReport,
  oversizedModeErrorCloseReport,
  publicErrorDiagnostics,
  createHarness,
} from "./host-node-harness.ts";

import {
  ModeLeaseError,
  type NodeTerminalHost,
  NodeTerminalHostError,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleReadResult,
} from "../../src/host/index.ts";
import { loadNativeBinding } from "../../src/host/native-loader.ts";

describe("SyTUI Node host", () => {
  it("turns malformed injected close results into one typed closed outcome", async () => {
    const malformed: NodeTerminalHandleCloseResult = { outcome: "closed" };
    Reflect.deleteProperty(malformed, "outcome");
    const harness = createHarness({ handleCloseResult: malformed });
    await harness.host.open();

    const first = harness.host.close();
    const duplicate = harness.host.close();
    expect(duplicate).toBe(first);
    await expect(first).resolves.toMatchObject({
      outcome: "failed",
      steps: [{ stage: "probes" }, { stage: "session" }, { stage: "handle", outcome: "failed" }],
      issues: [
        {
          stage: "handle",
          error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
        },
      ],
    });
    expect(harness.host.snapshot.state).toBe("closed");
    expect(harness.closePlans).toHaveLength(1);
  });

  it("requires a terminally closed probe result before reporting teardown completion", async () => {
    const harness = createHarness({
      probeClose: () => Promise.resolve(injectedProbeCloseSnapshot({ closed: false })),
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "uncertain" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "probes",
          outcome: "uncertain",
          error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
        },
      ],
    });
  });

  it("stops at once when native refuses a read because its queue is full", async () => {
    const queueFull = new Error(
      `SYTUI_NAPI_INVALID_STATE: ${loadNativeBinding().messages.queueFull} (5 > 4)`,
    );
    const harness = createHarness({ reads: [{ outcome: "input", input: "ab" }] });
    await harness.host.open();
    const waiting = Promise.withResolvers<void>();
    // Refused, refused again, and then a feed after the stop, which no route would ever answer.
    const feedInput = vi
      .fn<() => Promise<void>>(() => NEVER)
      .mockImplementationOnce(() => {
        throw queueFull;
      })
      .mockImplementationOnce(() => {
        waiting.resolve();
        throw queueFull;
      });
    harness.host.attachNativeInputIngress({ feedInput, resize: () => undefined });

    const reading = harness.host.read();
    await waiting.promise;
    await harness.host.stopNativeInputAdmissions();

    expect((await reading).outcome).toBe("unavailable");
    expect(feedInput).toHaveBeenCalledTimes(2);
    await harness.host.close();
  });

  it("passes physical input to native ingress without dispatching the TypeScript parser", async () => {
    const harness = createHarness({
      reads: [
        { outcome: "input", input: Uint8Array.of(0x1b, 0x5b, 0x41) },
        { outcome: "resize", columns: 100, rows: 30 },
      ],
    });
    await harness.host.open();
    const input: number[][] = [];
    const resizes: Array<readonly [number, number]> = [];
    const release = harness.host.attachNativeInputIngress({
      feedInput: (bytes): void => {
        input.push([...bytes]);
      },
      resize: (columns, rows): void => {
        resizes.push([columns, rows]);
      },
    });

    await expect(harness.host.read()).resolves.toEqual({
      outcome: "events",
      events: [],
      error: null,
    });
    await expect(harness.host.read()).resolves.toEqual({
      outcome: "events",
      events: [],
      error: null,
    });
    expect(input).toEqual([[0x1b, 0x5b, 0x41]]);
    expect(resizes).toEqual([[100, 30]]);
    release();
    await harness.host.close();
  });

  it("routes split terminal string replies through native input ownership", async () => {
    const harness = createHarness({
      reads: [
        { outcome: "input", input: ESC },
        { outcome: "input", input: "]1;ok" },
        { outcome: "input", input: "\u0007" },
      ],
    });
    await harness.host.open();
    const nativeInputs: number[][] = [];
    const release = harness.host.attachNativeInputIngress({
      feedInput: (bytes): void => {
        nativeInputs.push([...bytes]);
      },
      resize: () => undefined,
    });

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [],
      error: null,
    });
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [],
      error: null,
    });
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [],
      error: null,
    });
    expect(nativeInputs).toEqual([
      [...new TextEncoder().encode(ESC)],
      [...new TextEncoder().encode("]1;ok")],
      [0x07],
    ]);

    release();
    await harness.host.close();
  });

  it("does not fall back to the TypeScript parser when native input closes mid-read", async () => {
    const delayedRead = Promise.withResolvers<NodeTerminalHandleReadResult>();
    const nativeFeed = Promise.withResolvers<void>();
    const parser = new CountingInputDecoder();
    const harness = createHarness({
      parser,
      handleRead: () => delayedRead.promise,
    });
    await harness.host.open();

    let feedCalls = 0;
    const release = harness.host.attachNativeInputIngress({
      feedInput: () => {
        feedCalls += 1;
        return nativeFeed.promise;
      },
      resize: () => undefined,
    });
    const read = harness.host.read();
    await Promise.resolve();
    delayedRead.resolve({ outcome: "input", input: "late" });
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(feedCalls).toBe(1);

    const stopAdmissions = harness.host.stopNativeInputAdmissions();
    release();
    const close = harness.host.close();
    let closeSettled = false;
    void close.then(() => {
      closeSettled = true;
      return undefined;
    });
    await drainMicrotasks();
    expect(closeSettled).toBe(false);

    nativeFeed.reject(new Error("terminal key escape sequence is unsupported"));
    await expect(stopAdmissions).resolves.toBeUndefined();
    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(parser.feedCalls).toBe(0);
  });

  it("bounds a never-settling native feed while retaining its late admission", async () => {
    const delayedFeed = Promise.withResolvers<void>();
    const expiration = Promise.withResolvers<void>();
    const scheduled: number[] = [];
    let cancellations = 0;
    let expirationIndex: 0 | 1 = 0;
    const timerExpirations: readonly [Promise<void>, Promise<void>] = [expiration.promise, NEVER];
    const parser = new CountingInputDecoder();
    const harness = createHarness({
      parser,
      reads: [{ outcome: "input", input: "late" }],
      scheduler: {
        schedule(timeoutMs) {
          scheduled.push(timeoutMs);
          const expired = timerExpirations[expirationIndex];
          expirationIndex = 1;
          return {
            expired,
            cancel: () => {
              cancellations += 1;
            },
          };
        },
      },
    });
    await harness.host.open();

    const release = harness.host.attachNativeInputIngress({
      feedInput: () => delayedFeed.promise,
      resize: () => undefined,
    });
    const read = harness.host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();

    const stop = harness.host.stopNativeInputAdmissions();
    expect(scheduled).toEqual([100]);
    expiration.resolve(undefined);

    await expect(stop).rejects.toMatchObject({ code: "SYTUI_HOST_TEARDOWN_TIMEOUT" });
    expect(parser.feedCalls).toBe(0);

    release();
    delayedFeed.resolve(undefined);
    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    expect(parser.feedCalls).toBe(0);
    expect(cancellations).toBe(1);
    await expect(harness.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("tracks a native admission created while close starts synchronously", async () => {
    const delayedFeed = Promise.withResolvers<void>();
    const expiration = Promise.withResolvers<void>();
    let close: ReturnType<NodeTerminalHost["close"]> | undefined;
    let cancellations = 0;
    const harness = createHarness({
      reads: [{ outcome: "input", input: "late" }],
      scheduler: {
        schedule() {
          return {
            expired: expiration.promise,
            cancel: () => {
              cancellations += 1;
            },
          };
        },
      },
    });
    await harness.host.open();

    const release = harness.host.attachNativeInputIngress({
      feedInput: () => {
        close = harness.host.close();
        return delayedFeed.promise;
      },
      resize: () => undefined,
    });
    const read = harness.host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();

    expiration.resolve(undefined);
    const closeReport = await required(close);
    expect(closeReport.outcome).toBe("uncertain");
    expect(closeReport.steps).toEqual([
      { stage: "probes", outcome: "completed" },
      { stage: "session", outcome: "uncertain" },
      { stage: "handle", outcome: "uncertain" },
    ]);
    const sessionIssue = closeReport.issues.find((issue) => issue.stage === "session");
    expect(sessionIssue?.error.code).toBe("SYTUI_HOST_TEARDOWN_TIMEOUT");

    delayedFeed.resolve(undefined);
    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    expect(cancellations).toBe(1);
    release();
  });

  it("fences a delayed physical read after native ingress detaches", async () => {
    const delayedRead = Promise.withResolvers<NodeTerminalHandleReadResult>();
    const parser = new CountingInputDecoder();
    const harness = createHarness({
      parser,
      handleRead: () => delayedRead.promise,
    });
    await harness.host.open();

    const release = harness.host.attachNativeInputIngress({
      feedInput: () => undefined,
      resize: () => undefined,
    });
    const read = harness.host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    await expect(harness.host.stopNativeInputAdmissions()).resolves.toBeUndefined();
    release();
    let nextFeedCalls = 0;
    const nextRelease = harness.host.attachNativeInputIngress({
      feedInput: () => {
        nextFeedCalls += 1;
      },
      resize: () => undefined,
    });
    delayedRead.resolve({ outcome: "input", input: "late" });

    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    expect(parser.feedCalls).toBe(0);
    expect(nextFeedCalls).toBe(0);
    nextRelease();
    await harness.host.close();
  });

  it("keeps a same-object native ingress attached after a stale feed settles", async () => {
    const delayedFeed = Promise.withResolvers<void>();
    let feedCalls = 0;
    const feedResults: Array<Promise<void> | undefined> = [delayedFeed.promise, undefined];
    const ingress = {
      feedInput: () => {
        feedCalls += 1;
        return feedResults.shift();
      },
      resize: () => undefined,
    };
    const harness = createHarness({
      reads: [
        { outcome: "input", input: "old" },
        { outcome: "input", input: "new" },
      ],
    });
    await harness.host.open();
    const release = harness.host.attachNativeInputIngress(ingress);
    const firstRead = harness.host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(feedCalls).toBe(1);

    release();
    const reattached = harness.host.attachNativeInputIngress(ingress);
    delayedFeed.resolve();
    await expect(firstRead).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });

    await expect(harness.host.read()).resolves.toEqual({
      outcome: "events",
      events: [],
      error: null,
    });
    expect(feedCalls).toBe(2);
    reattached();
    await harness.host.close();
  });

  it("keeps a same-object native ingress attached after a stale EOF settles", async () => {
    const delayedEof = Promise.withResolvers<void>();
    let eofCalls = 0;
    const eofResults: Array<Promise<void> | undefined> = [delayedEof.promise, undefined];
    const ingress = {
      feedInput: () => undefined,
      resize: () => undefined,
      eof: () => {
        eofCalls += 1;
        return eofResults.shift();
      },
    };
    const harness = createHarness({
      reads: [{ outcome: "eof" }, { outcome: "eof" }],
    });
    await harness.host.open();
    const release = harness.host.attachNativeInputIngress(ingress);
    const firstRead = harness.host.read();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    expect(eofCalls).toBe(1);

    release();
    const reattached = harness.host.attachNativeInputIngress(ingress);
    delayedEof.resolve();
    await expect(firstRead).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });

    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    expect(eofCalls).toBe(2);
    reattached();
    await harness.host.close();
  });

  it.each([
    ["writing writer", { writerState: "writing" as const }],
    [
      "queued writer output",
      {
        queuedTransactions: 1,
        queuedBytes: 8,
        activeTransactionId: "pending-output",
        activeAcceptedByteOffset: 2,
      },
    ],
  ])("keeps an injected session close with %s uncertain", async (_label, sessionOptions) => {
    const harness = createHarness({
      sessionClose: () => Promise.resolve(injectedSessionCloseReport(sessionOptions)),
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "uncertain" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "session",
          outcome: "uncertain",
          error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
        },
      ],
    });
  });

  it("records an injected unreported mode restoration error as failed", async () => {
    const modeError = new ModeLeaseError(
      "SYTUI_MODE_CONTROLLER_FAILURE",
      "successful mode restoration",
      "injected mode restoration failure",
      "restore terminal mode state before reopening the route",
    );
    const harness = createHarness({
      sessionClose: () => Promise.resolve(injectedSessionCloseReport({ modeErrors: [modeError] })),
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "failed",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "failed" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "session",
          outcome: "failed",
          error: {
            code: "SYTUI_HOST_TEARDOWN_FAILURE",
          },
        },
      ],
    });
  });

  it.each([
    ["session errors", oversizedSessionErrorCloseReport],
    ["mode errors", oversizedModeErrorCloseReport],
  ] as const)(
    "bounds oversized injected %s as one typed teardown failure",
    async (_label, reportFactory) => {
      const harness = createHarness({
        sessionClose: () => Promise.resolve(reportFactory()),
      });
      await harness.host.open();

      const report = await harness.host.close();

      expect(report).toMatchObject({
        outcome: "failed",
        steps: [
          { stage: "probes", outcome: "completed" },
          { stage: "session", outcome: "failed" },
          { stage: "handle", outcome: "completed" },
        ],
        issues: [
          {
            stage: "session",
            outcome: "failed",
            error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
          },
        ],
      });
      expect(report.issues).toHaveLength(1);
      expect(harness.host.snapshot.lateTeardownIssues).toEqual([]);
    },
  );

  it.each([
    ["empty record", {}],
    ["probe ID", { ...injectedActiveProbeSnapshot(), probeId: "" }],
    ["feature", { ...injectedActiveProbeSnapshot(), feature: "" }],
    ["lease ID", { ...injectedActiveProbeSnapshot(), leaseId: "" }],
    ["route generation", { ...injectedActiveProbeSnapshot(), routeGeneration: "01" }],
    [
      "outer route generation relationship",
      { ...injectedActiveProbeSnapshot(), routeGeneration: "2" },
    ],
    ["epoch", { ...injectedActiveProbeSnapshot(), epoch: "-1" }],
    ["outer epoch relationship", { ...injectedActiveProbeSnapshot(), epoch: "9" }],
    ["start timestamp", { ...injectedActiveProbeSnapshot(), startedAtMs: Number.NaN }],
    [
      "deadline timestamp",
      { ...injectedActiveProbeSnapshot(), deadlineMs: Number.POSITIVE_INFINITY },
    ],
    ["timestamp order", { ...injectedActiveProbeSnapshot(), deadlineMs: 9 }],
    ["timeout ceiling", { ...injectedActiveProbeSnapshot(), deadlineMs: 5_011 }],
    ["reply count", { ...injectedActiveProbeSnapshot(), replyCount: -1 }],
    ["reply limit", { ...injectedActiveProbeSnapshot(), maxReplies: 65 }],
    ["count relationship", { ...injectedActiveProbeSnapshot(), replyCount: 9 }],
    [
      "sending reply count relationship",
      { ...injectedActiveProbeSnapshot(), phase: "sending", replyCount: 1 },
    ],
    ["phase", { ...injectedActiveProbeSnapshot(), phase: "settled" }],
    ["extra property", { ...injectedActiveProbeSnapshot(), injected: true }],
  ] as const)("rejects malformed active probe cleanup: %s", async (_label, malformedActive) => {
    const harness = createHarness({
      probeClose: () => {
        const snapshot = injectedProbeCloseSnapshot();
        Reflect.set(snapshot, "active", malformedActive);
        return Promise.resolve(snapshot);
      },
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "failed",
      steps: [
        { stage: "probes", outcome: "failed" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "probes",
          outcome: "failed",
          error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
        },
      ],
    });
    expect(report.issues).toHaveLength(1);
    expect(report.issues.flatMap((issue) => publicErrorDiagnostics(issue.error))).toEqual([
      "SYTUI_HOST_TEARDOWN_FAILURE: terminal host teardown failed",
      "successful terminal host teardown",
      "terminal host teardown failed",
      "discard the route and verify terminal restoration before reopening it",
    ]);
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);
  });

  it("uses closed diagnostics for direct host errors and injected handle reasons", async () => {
    const secret = "api_key=live-test-secret";
    const harness = createHarness({
      reads: [{ outcome: "unavailable", reason: secret }],
      handleCloseResult: { outcome: "uncertain", reason: secret },
    });
    await harness.host.open();

    const receipt = await harness.host.read();
    expect(receipt.error?.received).toBe("terminal handle operation failed");
    const close = await harness.host.close();
    const direct = new NodeTerminalHostError("SYTUI_HOST_HANDLE_FAILURE");
    const refusedHarness = createHarness({
      handleOpenResult: { outcome: "refused", reason: secret },
    });
    const refusal = refusedHarness.host.open();

    expect(close).toMatchObject({
      outcome: "uncertain",
      issues: [{ stage: "handle", outcome: "uncertain" }],
    });
    for (const diagnostic of publicErrorDiagnostics(direct)) {
      expect(diagnostic).not.toContain("arbitrary expected text");
      expect(diagnostic).not.toContain("Authorization: Basic");
      expect(diagnostic).not.toContain("dXNlcjpwYXNz");
      expect(diagnostic).not.toContain("token=");
      expect(diagnostic).not.toContain("live-test-secret");
    }
    await expect(refusal).rejects.toMatchObject({
      message: "SYTUI_HOST_HANDLE_REFUSED: terminal handle refused the request",
      expected: "an opened terminal handle",
      received: "terminal handle refused the request",
      remedy: "correct route configuration or inject an available terminal handle",
    });
    expect(receipt.error).toMatchObject({
      message: "SYTUI_HOST_HANDLE_FAILURE: terminal handle operation failed",
      expected: "a successful terminal handle operation",
      received: "terminal handle operation failed",
      remedy: "repair or replace the injected terminal handle",
    });
    const diagnostics = [
      ...publicErrorDiagnostics(direct),
      ...close.issues.flatMap((issue) => publicErrorDiagnostics(issue.error)),
    ];
    expect(diagnostics.join(" ")).not.toContain(secret);
    expect(diagnostics.join(" ")).not.toContain("live-test-secret");
  });

  it("continues ordered teardown and records restoration failure evidence", async () => {
    const harness = createHarness({ writerCloseFailure: true });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report.outcome).toBe("failed");
    expect(report.steps).toEqual([
      { stage: "probes", outcome: "completed" },
      { stage: "session", outcome: "failed" },
      { stage: "handle", outcome: "completed" },
    ]);
    expect(report.issues).toMatchObject([
      {
        stage: "session",
        outcome: "failed",
        error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
      },
    ]);
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);
  });

  it("names the failed write as the cause of an unconfirmed close", async () => {
    const harness = createHarness({
      handleCloseResult: { outcome: "uncertain", reason: "output: write EPIPE to /home/x" },
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(String(report.issues[0]?.error.cause)).toMatch(/EPIPE$/u);
  });

  it("records declared handle-close uncertainty without inventing a close frame", async () => {
    const harness = createHarness({
      handleCloseResult: { outcome: "uncertain", reason: "platform confirmation unavailable" },
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report.outcome).toBe("uncertain");
    expect(report.steps.at(-1)).toEqual({ stage: "handle", outcome: "uncertain" });
    expect(report.issues).toMatchObject([
      {
        stage: "handle",
        outcome: "uncertain",
        error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
      },
    ]);
    expect(harness.closePlans[0]).not.toHaveProperty("bytes");
    expect(harness.closePlans[0]).not.toHaveProperty("closeFrame");
  });
});
