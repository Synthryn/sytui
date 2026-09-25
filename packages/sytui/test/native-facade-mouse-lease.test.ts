import { describe, expect, it } from "vitest";

import {
  InputInteractionHost,
  type NativeSessionHandle,
  type NativeTerminalObservation,
  type NodeTerminalNativeInputIngress,
} from "@sytui/host-node";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import { createNativeFacadeBridge } from "../src/native-facade.ts";
import {
  FakeNativeSession,
  nativeInteractionArtifacts,
  requireNativeIngress,
  sourceFixture,
} from "./native-facade-fixtures.ts";

type NativeMouseModeLeaseRequest = Parameters<
  NonNullable<NativeSessionHandle["setMouseModeLease"]>
>[0];

const physicalObservation: NativeTerminalObservation = {
  route: "direct",
  columns: 80,
  rows: 24,
  colorDepth: "ansi256",
  inputIsTerminal: true,
  outputIsTerminal: true,
  headless: false,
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

function nativeSession(
  onLease: (request: NativeMouseModeLeaseRequest) => Promise<void> = () => Promise.resolve(),
  observation: NativeTerminalObservation | null = physicalObservation,
  headless = false,
): FakeNativeSession & Pick<NativeSessionHandle, "terminalObservation" | "setMouseModeLease"> {
  return Object.assign(new FakeNativeSession(headless), {
    terminalObservation: () => observation,
    setMouseModeLease: onLease,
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
  }> = {},
): Readonly<{
  readonly bridge: ReturnType<typeof createNativeFacadeBridge>;
  readonly events: string[];
  readonly ingress: { current: NodeTerminalNativeInputIngress | null };
}> {
  const events: string[] = [];
  const ingress = { current: null as NodeTerminalNativeInputIngress | null };
  const bridge = createNativeFacadeBridge({
    source: sourceFixture({ current: null }),
    viewport: { columns: 80, rows: 24 },
    interaction: interactionHost(),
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
      attachNativeInputIngress: (nativeIngress) => {
        events.push("attach");
        ingress.current = nativeIngress;
        return () => {
          events.push("remove");
          ingress.current = null;
        };
      },
    },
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

describe("native facade mouse mode lease", () => {
  it("waits for the flushed worker lease before input ingress and releases once", async () => {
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
    expect(fixture.events).toEqual([]);
    expect(fixture.ingress.current).toBeNull();

    acknowledgeAcquire.resolve();
    await starting;
    expect(fixture.events).toEqual(["attach", "output-ready"]);
    expect(requests).toEqual([{ operation: "acquire" }]);

    const ingress = requireNativeIngress(fixture.ingress.current);
    await ingress.feedInput(Uint8Array.of(65));
    expect(session.fedInput).toEqual([Uint8Array.of(65)]);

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

  it("fails closed when the native worker cannot acknowledge mouse ownership", async () => {
    const session = Object.assign(new FakeNativeSession(), {
      terminalObservation: () => physicalObservation,
    });
    const fixture = createBridge(session);

    await expect(fixture.bridge.start()).rejects.toThrow(
      "native session does not support acknowledged mouse mode leases",
    );
    expect(fixture.ingress.current).toBeNull();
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
    await expect(fixture.bridge.dispose()).rejects.toThrow(failure.message);
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release"]);
    expect(session.isDisposed()).toBe(false);
    expect(fixture.ingress.current).toBeNull();

    await expect(fixture.bridge.dispose()).resolves.toBeUndefined();
    expect(requests.map((request) => request.operation)).toEqual(["acquire", "release", "release"]);
    expect(session.isDisposed()).toBe(false);
  });
});
