import { beforeAll, describe, expect, it, vi } from "vitest";

import { admitNativeMessages } from "../src/host/native-messages.ts";
import {
  InputInteractionHost,
  type NativeSessionHandle,
  type NativeTerminalObservation,
  type NodeTerminalNativeInputIngress,
  type NativeInputRecord,
  type NativeInputAdmission,
} from "../src/host/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import type * as NativeFacadeRouting from "../src/native-facade-routing.ts";
import { createNativeFacadeBridge } from "../src/native-facade.ts";
import { nativeInteractionArtifacts, directSource } from "./native-facade-fixtures.ts";
import { FakeNativeSession, requireNativeIngress } from "./native-facade-fake-session.ts";
import { eventually } from "./support/eventually.ts";

const routeSettlementControl = vi.hoisted(() => ({
  settlement: null as Promise<void> | null,
  closeCalls: 0,
}));

vi.mock("../src/native-facade-routing.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof NativeFacadeRouting>();
  const createNativeFacadeRouteBridge: typeof actual.createNativeFacadeRouteBridge = (...args) => {
    const routeBridge = actual.createNativeFacadeRouteBridge(...args);
    if (routeBridge === null || routeSettlementControl.settlement === null) return routeBridge;
    return new Proxy(routeBridge, {
      get(target, property) {
        if (property === "whenSettled") return () => routeSettlementControl.settlement;
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        return (...methodArgs: unknown[]): unknown => {
          if (property === "close") routeSettlementControl.closeCalls += 1;
          const result: unknown = Reflect.apply(value, target, methodArgs);
          return result;
        };
      },
    });
  };
  return { ...actual, createNativeFacadeRouteBridge };
});

type NativeMouseModeLeaseRequest = Parameters<
  NonNullable<NativeSessionHandle["setMouseModeLease"]>
>[0];
type NativeMouseModeRestoreStatus = ReturnType<
  NonNullable<NativeSessionHandle["mouseModeRestoreStatus"]>
>;

const physicalObservation: NativeTerminalObservation = {
  route: "direct",
  columns: 80,
  rows: 24,
  colorDepth: "ansi256",
  inputIsTerminal: true,
  outputIsTerminal: true,
  headless: false,
  hostRoute: null,
  hostRouteGeneration: null,
  hostRouteEpoch: null,
  nativeSessionGeneration: "1",
  nativeRouteGeneration: "direct",
  resizeGeneration: "0",
  graphicsReuploadGeneration: "0",
  renderBackend: "cell",
  graphicsLossReason: null,
  graphicsProof: "open",
};

function interactionHost(): InputInteractionHost {
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  const replaced = interaction.replaceArtifacts(nativeInteractionArtifacts());
  if (!replaced.ok) throw new Error(replaced.error.code);
  return interaction;
}

function inputRecord(
  sequence: string,
  inputOffset: string,
  type: "mouse" | "key" | "focus",
): NativeInputRecord {
  const routeGeneration = "route-3";
  const event =
    type === "mouse"
      ? ({
          type,
          action: "press",
          button: "primary",
          column: 0,
          row: 0,
          delta: 0,
          modifiers: [],
          routeGeneration,
        } as const)
      : type === "key"
        ? ({ type, key: "ArrowUp", modifiers: [], routeGeneration } as const)
        : ({ type, focused: false, routeGeneration } as const);
  return { sequence, inputOffset, routeGeneration, event, target: null };
}

class ScriptedInputSession extends FakeNativeSession {
  /** Pointer records the native session produced, before the facade's admission gate. */
  offeredMouse = 0;
  readonly #drains: Array<{
    readonly events: readonly NativeInputRecord[];
    readonly admissions: readonly NativeInputAdmission[];
  }> = [];
  override feedInputWithAdmission(bytes: Uint8Array) {
    const index = this.fedInput.length;
    this.fedInput.push(new Uint8Array(bytes));
    const offset = (feed: number): string =>
      String(this.fedInput.slice(0, feed).reduce((total, input) => total + input.byteLength, 0));
    const records =
      // Fragmented records start in the earlier feed that opened the sequence.
      [
        [inputRecord("1", offset(0), "mouse")],
        [],
        [inputRecord("2", offset(1), "mouse")],
        [],
        [inputRecord("3", offset(3), "mouse")],
        [
          inputRecord("4", offset(5), "key"),
          inputRecord(
            "5",
            String(Number(offset(5)) + new TextEncoder().encode("\u001b[A").byteLength),
            "focus",
          ),
        ],
        [inputRecord("6", offset(6), "mouse")],
      ][index] ?? [];
    if (records.length === 0) return { count: 0, admissionId: null };
    this.offeredMouse += records.filter((record) => record.event.type === "mouse").length;
    const admissionId = `read-${index}`;
    const commit = this.lastAppliedCommit();
    if (commit === null) throw new Error("native commit missing");
    this.#drains.push({
      events: records,
      admissions: records.map((record) => ({
        sequence: record.sequence,
        admissionId,
        transaction: commit.transaction,
        sceneRevision: commit.sceneRevision,
        rootEpoch: commit.rootEpoch,
      })),
    });
    this.enqueueInput(Uint8Array.of(1));
    return { count: records.length, admissionId };
  }

  override drainInputEventsWithProvenance(maximum: number) {
    super.drainInputEvents(maximum);
    const drained = this.#drains.shift();
    return {
      bytes: new Uint8Array(),
      events: drained?.events ?? [],
      admissions: drained?.admissions ?? [],
    };
  }
}

function nativeSession(
  onLease: (request: NativeMouseModeLeaseRequest) => Promise<void> = () => Promise.resolve(),
  observation: NativeTerminalObservation | null = physicalObservation,
  headless = false,
  restoreStatus: () => NativeMouseModeRestoreStatus = () => "Unknown",
): FakeNativeSession &
  Pick<
    NativeSessionHandle,
    "terminalObservation" | "setMouseModeLease" | "mouseModeRestoreStatus"
  > {
  return Object.assign(new FakeNativeSession(headless), {
    terminalObservation: () => observation,
    setMouseModeLease: onLease,
    mouseModeRestoreStatus: restoreStatus,
  });
}

function createBridge(
  session: NativeSessionHandle,
  options: Readonly<{
    readonly mouseMode?: boolean;
    readonly nativeOwnership?: boolean;
    readonly sessionOwnership?: "app" | "caller";
    readonly observation?: NativeTerminalObservation | null;
    readonly headless?: boolean;
    readonly outputReadyFailure?: Error;
    readonly interaction?: InputInteractionHost;
    readonly arrivalWatermark?: () => bigint | null;
    readonly listener?: { current: (() => void) | null };
    readonly onPointerAdmission?: (admitted: boolean) => void;
  }> = {},
): Readonly<{
  readonly bridge: ReturnType<typeof createNativeFacadeBridge>;
  readonly events: string[];
  readonly ingress: { current: NodeTerminalNativeInputIngress | null };
}> {
  const events: string[] = [];
  const ingress = { current: null as NodeTerminalNativeInputIngress | null };
  const bridge = createNativeFacadeBridge({
    ...directSource(options.listener ?? { current: null }),
    viewport: { columns: 80, rows: 24 },
    interaction: options.interaction ?? interactionHost(),
    routeGeneration: "route-3",
    sessionFactory: () => session,
    sessionOwnership: options.sessionOwnership ?? "app",
    nativeOutputOwnership: options.nativeOwnership === false ? "host" : "native",
    modes: {
      alternateScreen: false,
      bracketedPaste: false,
      cursor: false,
      mouse: options.mouseMode !== false,
    },
    inputIngressHost: {
      inputArrivalWatermark: options.arrivalWatermark ?? (() => 0n),
      attachNativeInputIngress: (nativeIngress) => {
        events.push("attach");
        ingress.current = nativeIngress;
        return () => {
          events.push("remove");
          ingress.current = null;
        };
      },
    },
    ...(options.onPointerAdmission === undefined
      ? {}
      : { setNativePointerInputAdmission: options.onPointerAdmission }),
    motionAuthoring: {
      compile: () => ({
        policy: "full",
        transitions: [],
        keyframes: [],
        animations: [],
        diagnostics: [],
      }),
    },
    onNativeOutputReady: () => {
      events.push("output-ready");
      if (options.outputReadyFailure !== undefined) throw options.outputReadyFailure;
    },
  });
  return { bridge, events, ingress };
}

function createGateFixture(
  options: Parameters<typeof createBridge>[1] & { readonly name: string },
): Readonly<{
  readonly bridge: ReturnType<typeof createNativeFacadeBridge>;
  readonly events: string[];
  readonly ingress: { current: NodeTerminalNativeInputIngress | null };
  readonly requests: NativeMouseModeLeaseRequest[];
}> {
  const requests: NativeMouseModeLeaseRequest[] = [];
  const observation = Object.hasOwn(options, "observation")
    ? (options.observation ?? null)
    : physicalObservation;
  const session = nativeSession(
    (request) => {
      requests.push(request);
      return Promise.resolve();
    },
    observation,
    options.headless ?? false,
  );
  return { ...createBridge(session, options), requests };
}

function sessionWithLeaseResponses(
  responses: Promise<void>[],
  requests: NativeMouseModeLeaseRequest[],
): FakeNativeSession & Pick<NativeSessionHandle, "terminalObservation" | "setMouseModeLease"> {
  return nativeSession((request) => {
    requests.push(request);
    return responses.shift() ?? Promise.resolve();
  });
}

function sessionWithDeferredMouseRelease(
  requests: NativeMouseModeLeaseRequest[],
  releaseStarted: () => void,
  releaseAcknowledgement: Promise<void>,
  restoreStatus: () => NativeMouseModeRestoreStatus,
  confirmRestore: () => void,
): FakeNativeSession &
  Pick<
    NativeSessionHandle,
    "terminalObservation" | "setMouseModeLease" | "mouseModeRestoreStatus"
  > {
  let invocations = 0;
  return nativeSession(
    (request) => {
      requests.push(request);
      invocations += 1;
      if (invocations === 1) return Promise.resolve();
      releaseStarted();
      return releaseAcknowledgement.then(confirmRestore);
    },
    physicalObservation,
    false,
    restoreStatus,
  );
}

describe("native facade mouse mode lease", () => {
  // Every app here shares one compiler. A cold build would mount the first test's tree late.
  beforeAll(() => directSource({ current: null }).ready);

  it("rejects queued pre-ACK SGR and X10 while preserving mixed key and focus input", async () => {
    const acquired = Promise.withResolvers<void>();
    const acknowledge = Promise.withResolvers<void>();
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = Object.assign(new ScriptedInputSession(), {
      terminalObservation: () => physicalObservation,
      setMouseModeLease: (request: NativeMouseModeLeaseRequest) => {
        requests.push(request);
        acquired.resolve();
        return acknowledge.promise;
      },
      mouseModeRestoreStatus: () => "Unknown" as const,
    });
    const interaction = interactionHost();
    const dispatched: string[] = [];
    const originalDispatch = interaction.dispatchAsync.bind(interaction);
    interaction.dispatchAsync = (event) => {
      dispatched.push(event.type);
      return originalDispatch(event);
    };
    const fixture = createBridge(session, {
      interaction,
      arrivalWatermark: () => 4n,
    });
    const starting = fixture.bridge.start();
    await acquired.promise;
    // The early bytes are a complete SGR press, so the session produces a real pointer record.
    const pressBytes = new TextEncoder().encode("\u001b[<0;4;5M");
    await requireNativeIngress(fixture.ingress.current).feedInput(pressBytes, [
      { start: 0, end: pressBytes.byteLength, sequenceStartArrival: 1n },
    ]);
    expect(session.offeredMouse).toBe(1);
    expect(dispatched).toEqual([]);
    acknowledge.resolve();
    await starting;
    const ingress = requireNativeIngress(fixture.ingress.current);
    const feed = async (bytes: Uint8Array, arrival: bigint): Promise<void> => {
      await ingress.feedInput(bytes, [
        { start: 0, end: bytes.byteLength, sequenceStartArrival: arrival },
      ]);
    };
    await feed(new TextEncoder().encode("\u001b[<0;2"), 1n);
    await feed(new TextEncoder().encode(";3M"), 2n);
    await feed(new TextEncoder().encode("\u001b[M"), 3n);
    await feed(Uint8Array.of(96, 33, 34), 4n);
    await feed(new TextEncoder().encode("\u001b[A\u001b[O"), 4n);
    expect(session.offeredMouse).toBe(3);
    expect(dispatched).toEqual(["key", "focus"]);
    expect(interaction.snapshot.terminalFocused).toBe(false);

    await feed(pressBytes, 5n);
    expect(session.offeredMouse).toBe(4);
    expect(dispatched).toEqual(["key", "focus", "mouse"]);
    await ingress.feedInput(pressBytes);
    expect(dispatched).toEqual(["key", "focus", "mouse"]);
    await fixture.bridge.dispose();
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
  });

  it("dispatches a click read while the lease acknowledgement is still pending", async () => {
    const acquired = Promise.withResolvers<void>();
    const acknowledge = Promise.withResolvers<void>();
    const session = Object.assign(new ScriptedInputSession(), {
      terminalObservation: () => physicalObservation,
      setMouseModeLease: () => {
        acquired.resolve();
        return acknowledge.promise;
      },
      mouseModeRestoreStatus: () => "Unknown" as const,
    });
    const interaction = interactionHost();
    const dispatched: { type: string; pointerAdmitted: boolean }[] = [];
    const originalDispatch = interaction.dispatchAsync.bind(interaction);
    let pointerAdmitted = false;
    interaction.dispatchAsync = (event) => {
      // The application drops a mouse event while its own pointer admission is closed.
      dispatched.push({ type: event.type, pointerAdmitted });
      return originalDispatch(event);
    };
    const fixture = createBridge(session, {
      interaction,
      arrivalWatermark: () => 4n,
      onPointerAdmission: (admitted) => {
        pointerAdmitted = admitted;
      },
    });
    const starting = fixture.bridge.start();
    await acquired.promise;
    // The terminal reports the mouse once the mode is written, before the acknowledgement is read.
    const press = new TextEncoder().encode("\u001b[<0;4;5M");
    await requireNativeIngress(fixture.ingress.current).feedInput(press, [
      { start: 0, end: press.byteLength, sequenceStartArrival: 5n },
    ]);
    acknowledge.resolve();
    await starting;
    expect(dispatched).toEqual([{ type: "mouse", pointerAdmitted: true }]);
    await fixture.bridge.dispose();
  });

  it("never dispatches an early pointer record when the lease is rejected", async () => {
    const acquired = Promise.withResolvers<void>();
    const acknowledge = Promise.withResolvers<void>();
    const failure = new Error("mouse lease acknowledgement failed");
    const requests: NativeMouseModeLeaseRequest[] = [];
    const setMouseModeLease = vi
      .fn<(request: NativeMouseModeLeaseRequest) => Promise<void>>()
      .mockImplementationOnce((request) => {
        requests.push(request);
        acquired.resolve();
        return acknowledge.promise;
      })
      .mockImplementation((request) => {
        requests.push(request);
        return Promise.resolve();
      });
    const session = Object.assign(new ScriptedInputSession(), {
      terminalObservation: () => physicalObservation,
      setMouseModeLease,
      mouseModeRestoreStatus: () => "Unknown" as const,
    });
    const interaction = interactionHost();
    const dispatched: string[] = [];
    const originalDispatch = interaction.dispatchAsync.bind(interaction);
    interaction.dispatchAsync = (event) => {
      dispatched.push(event.type);
      return originalDispatch(event);
    };
    const fixture = createBridge(session, { interaction, arrivalWatermark: () => 4n });
    const starting = fixture.bridge.start();
    const outcome = starting.then(
      () => null,
      (error: unknown) => error,
    );
    await acquired.promise;
    const pressBytes = new TextEncoder().encode("\u001b[<0;4;5M");
    await requireNativeIngress(fixture.ingress.current).feedInput(pressBytes, [
      { start: 0, end: pressBytes.byteLength, sequenceStartArrival: 1n },
    ]);
    expect(session.offeredMouse).toBe(1);

    acknowledge.reject(failure);
    expect(await outcome).toBeInstanceOf(Error);
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
    expect(dispatched).toEqual([]);
    expect(fixture.ingress.current).toBeNull();
    expect(session.isDisposed()).toBe(true);
  });

  it("reads probe input before the flushed worker lease and releases once", async () => {
    const acquired = Promise.withResolvers<void>();
    const acknowledgeAcquire = Promise.withResolvers<void>();
    const requests: NativeMouseModeLeaseRequest[] = [];
    const flushed = { commits: 0, pendingOutput: 0 };
    const session = nativeSession((request) => {
      requests.push(request);
      flushed.commits = session.commits.length;
      flushed.pendingOutput = session.pendingOutput();
      acquired.resolve();
      return acknowledgeAcquire.promise;
    });
    const fixture = createBridge(session);

    const starting = fixture.bridge.start();
    await acquired.promise;
    expect(flushed).toEqual({ commits: 1, pendingOutput: 0 });
    expect(fixture.events).toEqual(["attach"]);
    const earlyIngress = requireNativeIngress(fixture.ingress.current);
    await earlyIngress.feedInput(Uint8Array.of(65));
    expect(session.fedInput).toEqual([Uint8Array.of(65)]);

    acknowledgeAcquire.resolve();
    await starting;
    expect(fixture.events).toEqual(["attach", "output-ready"]);
    expect(requests).toEqual([{ operation: "acquire" }]);

    const ingress = requireNativeIngress(fixture.ingress.current);
    await ingress.feedInput(Uint8Array.of(65));
    expect(session.fedInput).toEqual([Uint8Array.of(65), Uint8Array.of(65)]);

    fixture.bridge.resize(90, 30);
    await fixture.bridge.flush();
    expect(requests.map((request) => request.operation)).toEqual(["acquire"]);

    await Promise.all([fixture.bridge.dispose(), fixture.bridge.dispose()]);
    expect(requests).toEqual([{ operation: "acquire" }, { operation: "release" }]);
    expect(fixture.events).toContain("remove");
  });

  it.each([
    { name: "host ownership", nativeOwnership: false },
    { name: "unnegotiated mouse", mouseMode: false },
    {
      name: "headless worker",
      headless: true,
      observation: { ...physicalObservation, headless: true },
    },
    {
      name: "non-terminal input",
      observation: { ...physicalObservation, inputIsTerminal: false },
    },
    {
      name: "non-terminal output",
      observation: { ...physicalObservation, outputIsTerminal: false },
    },
    { name: "missing terminal evidence", observation: null },
  ] as const)("does not acquire a lease without $name", async (options) => {
    const fixture = createGateFixture(options);

    await fixture.bridge.start();
    expect(fixture.requests).toEqual([]);
    expect(fixture.ingress.current).not.toBeNull();
    await fixture.bridge.dispose();
  });

  it("releases a partially acquired lease when startup fails", async () => {
    const failure = new Error("mouse lease acknowledgement failed");
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = sessionWithLeaseResponses(
      [Promise.reject(failure), Promise.resolve()],
      requests,
    );
    const fixture = createBridge(session);

    await expect(fixture.bridge.start()).rejects.toThrow(failure.message);
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
    expect(fixture.ingress.current).toBeNull();
    expect(session.isDisposed()).toBe(true);
  });

  it("reports the failure that tore the bridge down, not a bare disposal", async () => {
    const acquired = Promise.withResolvers<void>();
    const listener: { current: (() => void) | null } = { current: null };
    const session = nativeSession(() => acquired.promise);
    const fixture = createBridge(session, { listener });
    const starting = fixture.bridge.start();
    const outcome = starting.then(
      () => null,
      (error: unknown) => error,
    );
    await eventually(() => expect(listener.current).not.toBeNull());
    session.throwOnCommit = true;
    listener.current?.();
    await Promise.resolve();
    acquired.resolve();

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty("message", expect.not.stringContaining("disposed during startup"));
  });

  it("asks for the lease again when a resize made the queued acquire stale", async () => {
    const stale = new Error(
      "SYTUI_NAPI_STALE_GENERATION: native terminal control generation is stale",
    );
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = sessionWithLeaseResponses(
      [Promise.reject(stale), Promise.reject(stale), Promise.resolve()],
      requests,
    );
    const fixture = createBridge(session);

    await fixture.bridge.start();

    expect(requests.map((request) => request.operation)).toEqual(["acquire", "acquire", "acquire"]);
    expect(fixture.ingress.current).not.toBeNull();
    expect(session.isDisposed()).toBe(false);
    await fixture.bridge.dispose();
  });

  it("asks for and gives back the lease again while frames fill the native queue", async () => {
    admitNativeMessages(
      {
        queueFull: "native pending work queue is full",
        residentLimit: "resident limit",
        incompleteDisposal: "incomplete disposal",
      },
      "/native.node",
    );
    const full = new Error(
      "SYTUI_NAPI_INVALID_STATE: native pending work queue is full (4202278 > 4194304)",
    );
    const answer = vi
      .fn<(request: NativeMouseModeLeaseRequest) => Promise<void>>()
      .mockRejectedValueOnce(full)
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(full)
      .mockResolvedValueOnce();
    const session = nativeSession(answer);
    const fixture = createBridge(session);

    await fixture.bridge.start();
    await fixture.bridge.dispose();

    expect(answer.mock.calls.map(([request]) => request.operation)).toEqual([
      "acquire",
      "acquire",
      "release",
      "release",
    ]);
    expect(session.isDisposed()).toBe(true);
  });

  it("keeps native output live without attaching ingress when mouse leasing is unavailable", async () => {
    const session = Object.assign(new FakeNativeSession(), {
      terminalObservation: () => physicalObservation,
    });
    const fixture = createBridge(session);

    await fixture.bridge.start();
    expect(fixture.ingress.current).toBeNull();
    expect(fixture.events).toEqual(["output-ready"]);
    expect(session.commits.length).toBeGreaterThan(0);
    await fixture.bridge.dispose();
    expect(session.isDisposed()).toBe(true);
  });

  it("restores the mouse lease after a later startup callback fails", async () => {
    const failure = new Error("native output readiness failed");
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = nativeSession((request) => {
      requests.push(request);
      return Promise.resolve();
    });
    const fixture = createBridge(session, { outputReadyFailure: failure });

    await expect(fixture.bridge.start()).rejects.toThrow(failure.message);
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
    expect(fixture.ingress.current).toBeNull();
    expect(session.isDisposed()).toBe(true);
  });

  it("retains a caller-owned mouse release obligation until worker acknowledgement", async () => {
    const failure = new Error("mouse mode restore failed");
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = sessionWithLeaseResponses(
      [Promise.resolve(), Promise.reject(failure), Promise.resolve()],
      requests,
    );
    const fixture = createBridge(session, { sessionOwnership: "caller" });

    await fixture.bridge.start();
    await expect(fixture.bridge.dispose()).rejects.toThrow(
      "native mouse mode restoration is unknown",
    );
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
    expect(session.isDisposed()).toBe(false);
    expect(fixture.ingress.current).toBeNull();

    await expect(fixture.bridge.dispose()).resolves.toBeUndefined();
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release", "release"]);
    expect(session.isDisposed()).toBe(false);
  });

  it("does not infer app-owned mouse restoration from session disposal", async () => {
    const failure = new Error("mouse mode restore failed");
    const restoreStatus = { current: "Unknown" as NativeMouseModeRestoreStatus };
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = Object.assign(
      sessionWithLeaseResponses(
        [Promise.resolve(), Promise.reject(failure), Promise.reject(failure)],
        requests,
      ),
      {
        mouseModeRestoreStatus: () => restoreStatus.current,
      },
    );
    const fixture = createBridge(session);

    await fixture.bridge.start();
    await expect(fixture.bridge.dispose()).rejects.toThrow(
      "native mouse mode restoration is unknown",
    );
    expect(session.isDisposed()).toBe(true);
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);

    await expect(fixture.bridge.dispose()).rejects.toThrow(
      "native mouse mode restoration is unknown",
    );
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release", "release"]);
    expect(session.isDisposed()).toBe(true);

    restoreStatus.current = "ConfirmedRestored";
    await expect(fixture.bridge.dispose()).resolves.toBeUndefined();
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release", "release"]);
  });

  it("bounds release wait, observes late restoration, and retries without duplicate release", async () => {
    vi.useFakeTimers();
    try {
      const requests: NativeMouseModeLeaseRequest[] = [];
      const releaseStarted = Promise.withResolvers<void>();
      const releaseAcknowledgement = Promise.withResolvers<void>();
      const restoreStatus = { current: "Unknown" as NativeMouseModeRestoreStatus };
      const session = sessionWithDeferredMouseRelease(
        requests,
        releaseStarted.resolve,
        releaseAcknowledgement.promise,
        () => restoreStatus.current,
        () => {
          restoreStatus.current = "ConfirmedRestored";
        },
      );
      const fixture = createBridge(session, { sessionOwnership: "caller" });

      await fixture.bridge.start();
      const closing = fixture.bridge.dispose();
      await releaseStarted.promise;
      const settled = closing.then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(String(await settled)).toContain("native mouse mode restoration is unknown");
      expect(restoreStatus.current).toBe("Unknown");
      expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
      expect(session.isDisposed()).toBe(false);

      const retry = fixture.bridge.dispose();
      releaseAcknowledgement.resolve();
      await expect(retry).resolves.toBeUndefined();
      expect(restoreStatus.current).toBe("ConfirmedRestored");
      expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
      expect(session.isDisposed()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries only mouse restoration while detached route settlement remains unknown", async () => {
    vi.useFakeTimers();
    const routeSettlement = Promise.withResolvers<void>();
    const initialRelease = Promise.withResolvers<void>();
    const unknownRelease = Promise.withResolvers<void>();
    const releaseAcknowledgement = Promise.withResolvers<void>();
    const restoreStatus = { current: "Unknown" as NativeMouseModeRestoreStatus };
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = Object.assign(
      sessionWithLeaseResponses(
        [
          Promise.resolve(),
          initialRelease.promise,
          unknownRelease.promise,
          releaseAcknowledgement.promise.then(() => {
            restoreStatus.current = "ConfirmedRestored";
            return undefined;
          }),
        ],
        requests,
      ),
      {
        mouseModeRestoreStatus: () => restoreStatus.current,
      },
    );
    routeSettlementControl.settlement = routeSettlement.promise;
    routeSettlementControl.closeCalls = 0;
    const fixture = createBridge(session, { sessionOwnership: "caller" });

    try {
      await fixture.bridge.start();
      const firstDispose = fixture.bridge.dispose().then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(50);
      expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
      initialRelease.reject(new Error("initial release failed"));
      const routeFailure = await firstDispose;
      expect(routeFailure).toBeInstanceOf(Error);
      expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
      expect(routeSettlementControl.closeCalls).toBe(1);
      expect(restoreStatus.current).toBe("Unknown");

      const unknownRetry = fixture.bridge.dispose();
      await vi.advanceTimersByTimeAsync(0);
      unknownRelease.reject(new Error("release remains unknown"));
      await expect(unknownRetry).rejects.toThrow("native mouse mode restoration is unknown");
      expect(requests.map((request) => request.operation)).toEqual([
        "acquire",
        "release",
        "release",
      ]);
      expect(routeSettlementControl.closeCalls).toBe(1);
      expect(restoreStatus.current).toBe("Unknown");

      const retry = fixture.bridge.dispose().then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(0);
      const repeatedRetry = fixture.bridge.dispose().then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(requests.map((request) => request.operation)).toEqual([
        "acquire",
        "release",
        "release",
        "release",
      ]);
      expect(routeSettlementControl.closeCalls).toBe(1);
      expect(restoreStatus.current).toBe("Unknown");

      releaseAcknowledgement.resolve();
      const [retryFailure, repeatedFailure] = await Promise.all([retry, repeatedRetry]);
      expect(retryFailure).toBe(routeFailure);
      expect(repeatedFailure).toBe(routeFailure);
      expect(restoreStatus.current).toBe("ConfirmedRestored");
      expect(requests.map((request) => request.operation)).toEqual([
        "acquire",
        "release",
        "release",
        "release",
      ]);
      expect(routeSettlementControl.closeCalls).toBe(1);

      const afterRestoration = await fixture.bridge.dispose().then(
        () => null,
        (error: unknown) => error,
      );
      expect(afterRestoration).toBe(routeFailure);
      expect(routeSettlementControl.closeCalls).toBe(1);
    } finally {
      releaseAcknowledgement.resolve();
      routeSettlementControl.settlement = null;
      routeSettlementControl.closeCalls = 0;
      vi.useRealTimers();
    }
  });

  it("does not let late route settlement complete an unconfirmed caller mouse release", async () => {
    vi.useFakeTimers();
    const routeSettlement = Promise.withResolvers<void>();
    const releaseStarted = Promise.withResolvers<void>();
    const releaseAcknowledgement = Promise.withResolvers<void>();
    const restoreStatus = { current: "Unknown" as NativeMouseModeRestoreStatus };
    const requests: NativeMouseModeLeaseRequest[] = [];
    const session = sessionWithDeferredMouseRelease(
      requests,
      releaseStarted.resolve,
      releaseAcknowledgement.promise,
      () => restoreStatus.current,
      () => {
        restoreStatus.current = "ConfirmedRestored";
      },
    );
    routeSettlementControl.settlement = routeSettlement.promise;
    const fixture = createBridge(session, { sessionOwnership: "caller" });

    try {
      await fixture.bridge.start();
      const closing = fixture.bridge.dispose().then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(50);
      await releaseStarted.promise;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await closing).toBeInstanceOf(Error);
      expect(restoreStatus.current).toBe("Unknown");
      expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
      expect(session.isDisposed()).toBe(false);

      routeSettlement.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(restoreStatus.current).toBe("Unknown");
      expect(session.isDisposed()).toBe(false);
      const retry = fixture.bridge.dispose();
      let retrySettled = false;
      void retry.then(
        () => {
          retrySettled = true;
          return undefined;
        },
        () => {
          retrySettled = true;
          return undefined;
        },
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(retrySettled).toBe(false);
      expect(restoreStatus.current).toBe("Unknown");
      expect(session.isDisposed()).toBe(false);
      expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);

      releaseAcknowledgement.resolve();
      await expect(retry).resolves.toBeUndefined();
      expect(restoreStatus.current).toBe("ConfirmedRestored");
      expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
      expect(session.isDisposed()).toBe(false);
    } finally {
      routeSettlement.resolve();
      releaseAcknowledgement.resolve();
      await vi.runAllTimersAsync();
      await fixture.bridge.dispose().catch(() => undefined);
      routeSettlementControl.settlement = null;
      vi.useRealTimers();
    }
  });
});
