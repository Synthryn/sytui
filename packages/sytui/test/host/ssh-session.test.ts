import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

import type { RouteEvidence } from "../../src/spec/index.ts";

import {
  CapabilityLedger,
  createSshRemoteSession,
  ensureSshResourceLease,
  InputParser,
  ModeLeaseManager,
  type ModeController,
  type SshDuplexStream,
  type SshDisconnectEvent,
  type SshResizeContext,
  type SshResizeTransport,
  type SshRemoteSessionCloseReport,
  type SshRemoteSession,
  type SshResourceLease,
  type SshStreamEvent,
  type SshStreamListener,
  type SshStreamWriteResult,
  type InputParserEvent,
  type TerminalMode,
} from "../../src/host/index.ts";

function route(routeId: string, routeGeneration: string): RouteEvidence {
  return Object.freeze({
    routeId,
    routeGeneration,
    observedAt: "1",
    topology: Object.freeze([
      Object.freeze({
        kind: "ssh" as const,
        name: "test-ssh",
        version: "0.1",
        configurationHash: null,
      }),
    ]),
  });
}

class FakeSshStream extends EventEmitter implements SshDuplexStream {
  readonly writes: Uint8Array[] = [];
  endCalls = 0;
  destroyCalls = 0;
  blockWrites = false;

  write(bytes: Uint8Array): SshStreamWriteResult | PromiseLike<SshStreamWriteResult> {
    this.writes.push(bytes.slice());
    return !this.blockWrites;
  }

  end(): void {
    this.endCalls += 1;
  }

  destroy(): void {
    this.destroyCalls += 1;
  }
}

class SyncFailureSshStream extends FakeSshStream {
  override write(_bytes: Uint8Array): SshStreamWriteResult {
    throw new Error("sync write failed");
  }
}

class AsyncFailureSshStream extends FakeSshStream {
  override write(_bytes: Uint8Array): Promise<SshStreamWriteResult> {
    return Promise.reject(new Error("async write failed"));
  }
}

class NeverSettlingWriteSshStream extends FakeSshStream {
  override write(bytes: Uint8Array): Promise<SshStreamWriteResult> {
    this.writes.push(bytes.slice());
    return new Promise<SshStreamWriteResult>(() => undefined);
  }
}

class CloseOnRegisterSshStream extends FakeSshStream {
  readonly #invalidation: "close" | "end" | "error" | null;
  onRegister: (() => void) | undefined;
  #invalidatedDuringRegistration = false;

  constructor(invalidation: "close" | "end" | "error" | null = null) {
    super();
    this.#invalidation = invalidation;
  }

  override on(event: SshStreamEvent, listener: SshStreamListener): this {
    if (this.#invalidation === null && !this.#invalidatedDuringRegistration) {
      this.#invalidatedDuringRegistration = true;
      this.onRegister?.();
    }
    const stream = super.on(event, listener);
    if (this.#invalidation === event && !this.#invalidatedDuringRegistration) {
      this.#invalidatedDuringRegistration = true;
      if (event === "error") this.emit(event, new Error("registration error"));
      else this.emit(event);
    }
    return stream;
  }
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function firstWrite(stream: FakeSshStream): Uint8Array {
  return stream.writes[0] ?? new Uint8Array();
}

function eventText(event: InputParserEvent): string {
  return event.type === "text" ? event.text : event.type;
}

function requireListener(stream: FakeSshStream): (...arguments_: readonly unknown[]) => void {
  const listener = stream.listeners("data")[0];
  if (typeof listener !== "function") throw new Error("missing stream data listener");
  return listener;
}

function resolveResize(resolve: (() => void) | undefined): void {
  resolve?.();
}

function signalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function modeState(enabled: boolean): string {
  return enabled ? "enabled" : "disabled";
}

async function assertWriteFailure(stream: SshDuplexStream): Promise<SshRemoteSessionCloseReport> {
  const calls: string[] = [];
  let disconnects = 0;
  const session = createSshRemoteSession({
    route: route("ssh-write-failure", "1"),
    stream,
    initialModes: ["cursor"],
    modeController: {
      read: () => "disabled",
      set: (mode, enabled) => {
        calls.push(`${mode}:${modeState(enabled)}`);
      },
    },
    onDisconnect: () => {
      disconnects += 1;
    },
  });
  await session.open();
  await expect(
    session.send({
      transactionId: "tx-failure",
      targetFrameId: "frame-failure",
      bytes: new TextEncoder().encode("failure"),
      completeFrame: true,
    }),
  ).rejects.toMatchObject({ code: "SYTUI_SSH_TRANSPORT_FAILURE" });
  const report = await session.whenClosed();
  expect(report.reason).toBe("error");
  expect(disconnects).toBe(1);
  expect(calls).toEqual(["cursor:enabled", "cursor:disabled"]);
  await expect(session.close()).resolves.toBe(report);
  return report;
}

describe("caller-owned SSH remote sessions", () => {
  it.each([
    { event: null, reason: "explicit", label: "explicit close" },
    { event: "end", reason: "end", label: "stream end" },
    { event: "close", reason: "close", label: "stream close" },
    { event: "error", reason: "error", label: "stream error" },
  ] as const)(
    "does not open after synchronous $label during listener registration",
    async ({ event, reason }) => {
      const stream = new CloseOnRegisterSshStream(event);
      let session: SshRemoteSession | undefined;
      const sessionRoute = route("ssh-register-close", "1");
      const capabilities = new CapabilityLedger({
        route: sessionRoute.routeId,
        routeGeneration: sessionRoute.routeGeneration,
      });
      const parser = new InputParser({ routeGeneration: sessionRoute.routeGeneration });
      stream.onRegister = () => {
        void session?.close();
      };
      const modeCalls: string[] = [];
      let disconnects = 0;
      const streamLease = ensureSshResourceLease(stream);
      const capabilitiesLease = ensureSshResourceLease(capabilities);
      const parserLease = ensureSshResourceLease(parser);
      session = createSshRemoteSession({
        route: sessionRoute,
        stream,
        capabilities,
        parser,
        initialModes: ["cursor"],
        modeController: {
          read: (mode) => {
            modeCalls.push(`${mode}:read`);
            return "disabled";
          },
          set: (mode, enabled) => {
            modeCalls.push(`${mode}:${modeState(enabled)}`);
          },
        },
        onDisconnect: () => {
          disconnects += 1;
        },
      });
      const modesLease = ensureSshResourceLease(session.modes);
      const openError = await session.open().then(
        () => null,
        (cause: unknown) => cause,
      );
      const report = await session.whenClosed();
      expect(report.reason).toBe(reason);
      await expect(session.close()).resolves.toBe(report);
      expect(session.session.snapshot.state).toBe("closed");
      expect(modeCalls).toEqual([]);
      expect(disconnects).toBe(1);
      expect(streamLease).toMatchObject({ claimed: false, retired: true });
      expect(capabilitiesLease).toMatchObject({ claimed: false, retired: false });
      expect(modesLease).toMatchObject({ claimed: false, retired: true });
      expect(parserLease).toMatchObject({ claimed: false, retired: false });
      expect(openError).toMatchObject({ code: "SYTUI_SSH_CLOSED" });
      expect(stream.listenerCount("data")).toBe(0);
      expect(stream.listenerCount("end")).toBe(0);
      expect(stream.listenerCount("close")).toBe(0);
      expect(stream.listenerCount("error")).toBe(0);
      expect(stream.listenerCount("drain")).toBe(0);
      expect(stream.endCalls).toBe(0);
      expect(stream.destroyCalls).toBe(0);
    },
  );

  it("fences a deferred open when close wins the lifecycle race", async () => {
    const stream = new FakeSshStream();
    const lease = ensureSshResourceLease(stream);
    const session = createSshRemoteSession({ route: route("ssh-open-close", "1"), stream });
    const opening = session.open();
    const closing = session.close();
    await expect(opening).rejects.toMatchObject({ code: "SYTUI_SSH_CLOSED" });
    await expect(closing).resolves.toMatchObject({ state: "closed" });
    expect(stream.listenerCount("data")).toBe(0);
    expect(stream.listenerCount("close")).toBe(0);
    expect(lease.claimed).toBe(false);
    expect(lease.retired).toBe(true);
  });

  it("requires a fresh stream for every route generation", async () => {
    const stream = new FakeSshStream();
    const session = createSshRemoteSession({ route: route("ssh-shared", "1"), stream });
    expect(() => createSshRemoteSession({ route: route("ssh-shared", "2"), stream })).toThrow(
      /SYTUI_SSH_STREAM_IN_USE/u,
    );
    await session.open();
    await session.close();
    expect(() => createSshRemoteSession({ route: route("ssh-shared", "2"), stream })).toThrow(
      /SYTUI_SSH_STREAM_IN_USE/u,
    );
  });

  it("does not let a caller-supplied no-op lease bypass stream ownership", async () => {
    const stream = new FakeSshStream();
    const hostileLease = Object.freeze({
      claimed: false,
      retired: false,
      claim: () => undefined,
      release: () => undefined,
      retire: () => undefined,
    }) as SshResourceLease;
    const first = createSshRemoteSession({
      route: route("ssh-host-owned", "1"),
      stream,
      streamLease: hostileLease,
    });
    expect(() =>
      createSshRemoteSession({
        route: route("ssh-host-owned", "2"),
        stream,
        streamLease: hostileLease,
      }),
    ).toThrow(/SYTUI_SSH_STREAM_IN_USE/u);
    await first.close();
  });

  it("does not leak resource claims when a callback accessor throws", async () => {
    const stream = new FakeSshStream();
    const capabilities = new CapabilityLedger({
      route: "ssh-callback-accessor",
      routeGeneration: "1",
    });
    const modes = new ModeLeaseManager();
    const parser = new InputParser({ routeGeneration: "1" });
    const leases = [
      ensureSshResourceLease(stream),
      ensureSshResourceLease(capabilities),
      ensureSshResourceLease(modes),
      ensureSshResourceLease(parser),
    ];
    const options = {
      route: route("ssh-callback-accessor", "1"),
      stream,
      capabilities,
      modes,
      parser,
      get onEvent(): never {
        throw new Error("onEvent accessor failed");
      },
    };

    expect(() => createSshRemoteSession(options)).toThrow(/onEvent accessor failed/u);
    expect(leases.map((lease) => [lease.claimed, lease.retired])).toEqual([
      [false, false],
      [false, false],
      [false, false],
      [false, false],
    ]);

    const session = createSshRemoteSession({
      route: route("ssh-callback-accessor", "1"),
      stream,
      capabilities,
      modes,
      parser,
    });
    await expect(session.open()).resolves.toMatchObject({ state: "active" });
    await session.close();
  });

  it("does not close a mode manager shared with another live session", async () => {
    const modes = new ModeLeaseManager();
    const first = createSshRemoteSession({
      route: route("ssh-modes-a", "1"),
      stream: new FakeSshStream(),
      modes,
    });
    expect(() =>
      createSshRemoteSession({
        route: route("ssh-modes-b", "1"),
        stream: new FakeSshStream(),
        modes,
      }),
    ).toThrow(/SYTUI_SSH_MODES_IN_USE/u);
    await first.close();
  });

  it("does not share a parser between live sessions", async () => {
    const parser = new InputParser({ routeGeneration: "1" });
    const first = createSshRemoteSession({
      route: route("ssh-parser-a", "1"),
      stream: new FakeSshStream(),
      parser,
    });
    expect(() =>
      createSshRemoteSession({
        route: route("ssh-parser-b", "1"),
        stream: new FakeSshStream(),
        parser,
      }),
    ).toThrow(/SYTUI_SSH_PARSER_IN_USE/u);
    await first.close();
  });

  it("supports a premarked frozen caller stream", async () => {
    const stream = {
      on: () => undefined,
      removeListener: () => undefined,
      write: () => true,
    };
    const lease = ensureSshResourceLease(stream);
    Object.freeze(stream);
    expect(Object.isFrozen(stream)).toBe(true);
    const session = createSshRemoteSession({
      route: route("ssh-frozen", "1"),
      stream,
      streamLease: lease,
    });
    await session.open();
    await session.close();
  });

  it("rejects an unmarked frozen caller stream", () => {
    const stream = Object.freeze({
      on: () => undefined,
      removeListener: () => undefined,
      write: () => true,
    });
    expect(() =>
      createSshRemoteSession({ route: route("ssh-frozen-rejected", "1"), stream }),
    ).toThrow(/SYTUI_SSH_STREAM_IN_USE/u);
  });

  it("keeps stream bytes and capabilities isolated between sessions", async () => {
    const streamA = new FakeSshStream();
    const streamB = new FakeSshStream();
    const eventsA: string[] = [];
    const eventsB: string[] = [];
    const sessionA = createSshRemoteSession({
      route: route("ssh-a", "1"),
      stream: streamA,
      onEvent: (event) => eventsA.push(eventText(event)),
    });
    const sessionB = createSshRemoteSession({
      route: route("ssh-b", "1"),
      stream: streamB,
      onEvent: (event) => eventsB.push(eventText(event)),
    });

    await Promise.all([sessionA.open(), sessionB.open()]);
    await sessionA.send({
      transactionId: "tx-a",
      targetFrameId: "frame-a",
      bytes: new TextEncoder().encode("A-output"),
      completeFrame: true,
    });
    await sessionB.send({
      transactionId: "tx-b",
      targetFrameId: "frame-b",
      bytes: new TextEncoder().encode("B-output"),
      completeFrame: true,
    });

    streamA.emit("data", new TextEncoder().encode("A-input"));
    streamB.emit("data", new TextEncoder().encode("B-input"));
    expect(text(firstWrite(streamA))).toBe("A-output");
    expect(text(firstWrite(streamB))).toBe("B-output");
    expect(eventsA).toEqual(["A-input"]);
    expect(eventsB).toEqual(["B-input"]);

    const observation = sessionA.observeCapability({
      feature: "mouse",
      state: "observed",
      route: "ssh-a",
      routeGeneration: "1",
      source: "route-observation",
      observedAt: "2",
      presentationObservation: true,
    });
    expect(observation.outcome).toBe("accepted");
    expect(sessionA.capabilities.get("mouse").state).toBe("observed");
    expect(sessionB.capabilities.get("mouse").state).toBe("unknown");

    await Promise.all([sessionA.close(), sessionB.close()]);
  });

  it("forwards resize with the current route identity", async () => {
    const stream = new FakeSshStream();
    const resizeCalls: Array<{ columns: number; rows: number; context: SshResizeContext }> = [];
    const resize: SshResizeTransport = {
      resize(columns, rows, context) {
        resizeCalls.push({ columns, rows, context });
      },
    };
    const events: string[] = [];
    const session = createSshRemoteSession({
      route: route("ssh-resize", "7"),
      stream,
      resize,
      onEvent: (event) => events.push(event.type),
    });

    await session.open();
    await expect(session.resize(132, 44, { atMs: 5 })).resolves.toMatchObject({
      columns: 132,
      outcome: "forwarded",
      routeGeneration: "7",
      rows: 44,
    });
    expect(resizeCalls).toHaveLength(1);
    expect(resizeCalls[0]).toMatchObject({
      columns: 132,
      rows: 44,
      context: { routeGeneration: "7", routeId: "ssh-resize" },
    });
    expect(events).toEqual(["resize"]);
    expect(session.snapshot.dimensions).toEqual({ columns: 132, rows: 44 });
    await expect(session.resize(80, 24, { routeGeneration: "stale" })).resolves.toMatchObject({
      outcome: "quarantined",
      reason: "stale-generation",
    });
    expect(resizeCalls).toHaveLength(1);
    await session.close();
  });

  it("treats Node false as an accepted chunk and resumes on drain", async () => {
    const stream = new FakeSshStream();
    stream.blockWrites = true;
    const session = createSshRemoteSession({ route: route("ssh-drain", "1"), stream });
    await session.open();

    const pending = session.send({
      transactionId: "tx-drain",
      targetFrameId: "frame-drain",
      bytes: new TextEncoder().encode("blocked-output"),
      completeFrame: true,
    });
    await expect(pending).resolves.toMatchObject({ outcome: "completed" });
    expect(stream.writes).toHaveLength(1);
    expect(session.writer.snapshot.state).toBe("idle");
    stream.blockWrites = false;
    stream.emit("drain");
    expect(stream.writes).toHaveLength(1);
    await session.close();
  });

  it("waits for drain before sending a queued transaction after Node backpressure", async () => {
    const stream = new FakeSshStream();
    stream.blockWrites = true;
    const session = createSshRemoteSession({ route: route("ssh-drain-queue", "1"), stream });
    await session.open();

    const first = session.send({
      transactionId: "tx-drain-first",
      targetFrameId: "frame-drain-first",
      bytes: new TextEncoder().encode("first"),
      completeFrame: true,
    });
    const second = session.send({
      transactionId: "tx-drain-second",
      targetFrameId: "frame-drain-second",
      bytes: new TextEncoder().encode("second"),
      completeFrame: true,
    });
    await expect(first).resolves.toMatchObject({ outcome: "completed" });
    await Promise.resolve();
    expect(stream.writes).toHaveLength(1);

    stream.blockWrites = false;
    stream.emit("drain");
    await expect(second).resolves.toMatchObject({ outcome: "completed" });
    expect(stream.writes).toHaveLength(2);
    await session.close();
  });

  it("normalizes synchronous and asynchronous write failures into one cleanup", async () => {
    const reports = await Promise.all([
      assertWriteFailure(new SyncFailureSshStream()),
      assertWriteFailure(new AsyncFailureSshStream()),
    ]);
    expect(reports.map((report) => report.reason)).toEqual(["error", "error"]);
  });

  it("cancels a never-settling stream write during close", async () => {
    const stream = new NeverSettlingWriteSshStream();
    const session = createSshRemoteSession({ route: route("ssh-write-close", "1"), stream });
    await session.open();
    const sending = session.send({
      transactionId: "tx-write-close",
      targetFrameId: "frame-write-close",
      bytes: new TextEncoder().encode("pending"),
      completeFrame: true,
    });
    await expect(
      Promise.race([
        session.close(),
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("SSH close did not settle")), 100);
        }),
      ]),
    ).resolves.toMatchObject({ state: "closed", errors: [] });
    await expect(sending).rejects.toMatchObject({ code: "SYTUI_SSH_TRANSPORT_FAILURE" });
    expect(stream.endCalls).toBe(0);
    expect(stream.destroyCalls).toBe(0);
  });

  it("does not disconnect for a rejected output contract", async () => {
    const session = createSshRemoteSession({
      route: route("ssh-invalid-output", "1"),
      stream: new FakeSshStream(),
    });
    await session.open();
    await expect(
      session.send({
        transactionId: "tx-invalid",
        targetFrameId: "frame-invalid",
        bytes: new TextEncoder().encode("invalid"),
        completeFrame: false,
      }),
    ).rejects.toMatchObject({ code: "SYTUI_SESSION_RECOVERY_REQUIRED" });
    expect(session.snapshot.state).toBe("active");
    await session.close();
  });

  it("fences delayed input and lets a fresh route bypass an old resize", async () => {
    const stream = new FakeSshStream();
    const nextStream = new FakeSshStream();
    let releaseResize: (() => void) | undefined;
    let resizeSignal: AbortSignal | undefined;
    const resize: SshResizeTransport = {
      resize: (_columns, _rows, context) => {
        resizeSignal = context.signal;
        return new Promise<void>((resolve) => {
          releaseResize = resolve;
        });
      },
    };
    const received: string[] = [];
    const session = createSshRemoteSession({
      route: route("ssh-fence", "1"),
      stream,
      resize,
      onEvent: (event) => received.push(eventText(event)),
    });
    await session.open();

    const oldData = requireListener(stream);
    const resizeResult = session.resize(90, 30);
    await Promise.resolve();
    await Promise.resolve();
    expect(session.feedInput("old", { routeGeneration: "0" }).outcome).toBe("quarantined");
    await session.close();
    expect(signalAborted(resizeSignal)).toBe(true);
    oldData(new TextEncoder().encode("delayed"));
    expect(received).toEqual(["resize"]);
    expect(session.snapshot.quarantinedBytes).toBe(10);

    resolveResize(releaseResize);
    await expect(resizeResult).resolves.toMatchObject({
      outcome: "quarantined",
      reason: "stale-generation",
    });

    const nextResize: SshResizeTransport = {
      resize: () => undefined,
    };
    const nextSession = createSshRemoteSession({
      route: route("ssh-fence", "2"),
      stream: nextStream,
      resize: nextResize,
    });
    await nextSession.open();
    await expect(nextSession.resize(100, 40)).resolves.toMatchObject({ outcome: "forwarded" });
    await nextSession.close();
  });

  it("settles a never-ending resize when the route closes", async () => {
    const stream = new FakeSshStream();
    const resize: SshResizeTransport = {
      resize: () => new Promise<void>(() => undefined),
    };
    const session = createSshRemoteSession({
      route: route("ssh-resize-close", "1"),
      stream,
      resize,
    });
    await session.open();
    const pending = session.resize(100, 40);
    await Promise.resolve();
    await session.close();
    await expect(pending).resolves.toMatchObject({
      outcome: "quarantined",
      reason: "stale-generation",
    });
  });

  it("does not wait for a never-settling disconnect callback", async () => {
    const stream = new FakeSshStream();
    const lease = ensureSshResourceLease(stream);
    let callbacks = 0;
    const session = createSshRemoteSession({
      route: route("ssh-callback-close", "2"),
      stream,
      onDisconnect: () => {
        callbacks += 1;
        return new Promise<void>(() => undefined);
      },
    });
    await session.open();
    const report = await Promise.race([
      session.close(),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error("SSH close waited for disconnect callback")), 100);
      }),
    ]);
    expect(report.state).toBe("closed");
    expect(callbacks).toBe(1);
    expect(lease.claimed).toBe(false);
    expect(lease.retired).toBe(true);
  });

  it("detaches a rejecting disconnect callback", async () => {
    const session = createSshRemoteSession({
      route: route("ssh-callback-reject", "1"),
      stream: new FakeSshStream(),
      onDisconnect: () => Promise.reject(new Error("disconnect callback failed")),
    });
    await session.open();
    await expect(session.close()).resolves.toMatchObject({ state: "closed" });
    await Promise.resolve();
    expect(session.snapshot.state).toBe("closed");
  });

  it("restores modes exactly on disconnect without taking stream ownership", async () => {
    const stream = new FakeSshStream();
    const calls: string[] = [];
    const modeController: ModeController = {
      read: (mode: TerminalMode) => {
        calls.push(`${mode}:read`);
        return "disabled";
      },
      set: (mode, enabled) => {
        calls.push(`${mode}:${modeState(enabled)}`);
      },
    };
    const disconnects: SshDisconnectEvent[] = [];
    const session = createSshRemoteSession({
      route: route("ssh-close", "1"),
      stream,
      modeController,
      initialModes: ["raw", "cursor"],
      onDisconnect: (event) => {
        disconnects.push(event);
      },
    });

    await session.open();
    stream.emit("close");
    const report = await session.whenClosed();
    expect(report.reason).toBe("close");
    expect(report.errors).toEqual([]);
    expect(calls).toEqual([
      "raw:read",
      "raw:enabled",
      "cursor:read",
      "cursor:enabled",
      "cursor:disabled",
      "raw:disabled",
    ]);
    expect(disconnects).toHaveLength(1);
    expect(stream.endCalls).toBe(0);
    expect(stream.destroyCalls).toBe(0);
    expect(() =>
      session.capabilities.observe({
        feature: "mouse",
        state: "observed",
        route: "ssh-close",
        routeGeneration: "1",
        source: "route-observation",
        observedAt: "2",
        presentationObservation: true,
      }),
    ).toThrow(/SYTUI_SSH_CLOSED/u);
    stream.emit("data", new TextEncoder().encode("stale"));
    expect(session.snapshot.quarantinedBytes).toBe(0);
  });

  it("quarantines the remainder of a chunk after a callback closes the route", async () => {
    const stream = new FakeSshStream();
    let session: SshRemoteSession | undefined;
    let callbackCount = 0;
    session = createSshRemoteSession({
      route: route("ssh-callback-close", "1"),
      stream,
      onEvent: () => {
        callbackCount += 1;
        void session?.close();
      },
    });
    await session.open();
    stream.emit("data", new TextEncoder().encode("x".repeat(70_000)));
    expect(session.snapshot.inputBytes).toBe(65_536);
    expect(session.snapshot.quarantinedBytes).toBe(4_464);
    await session.whenClosed();
    expect(callbackCount).toBe(1);
  });
});
