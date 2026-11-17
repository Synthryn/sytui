import { describe, expect, it } from "vitest";
import type { RouteEvidence } from "../../src/spec/index.ts";
import {
  CapabilityLedger,
  createFacadeInteractionHost,
  createTerminalApp,
  TerminalInputDecoder,
  ModeLeaseManager,
  NodeTerminalHost,
  normalizeTerminalResourceProfile,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  type ModeController,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type PosixTtyRouteConfiguration,
  type TerminalAppInputRouteIdentity,
  type InputParserEvent,
  type TerminalAppInputAdmissionPolicy,
} from "../../src/host/index.ts";
import { frame } from "./frame-fixture.ts";

const HASH = "a".repeat(64);
const NEVER = new Promise<void>(() => undefined);

describe("terminal app host input admission", () => {
  it("filters a pending native-owner pointer against the route current after read", async () => {
    const readStarted = Promise.withResolvers<void>();
    const readGate = Promise.withResolvers<void>();
    const terminalRoute = route();
    const capabilities = new CapabilityLedger({
      route: terminalRoute.routeId,
      routeGeneration: terminalRoute.routeGeneration,
    });
    const policyRoutes: TerminalAppInputRouteIdentity[] = [];
    const policy: TerminalAppInputAdmissionPolicy = (events, currentRoute) => {
      policyRoutes.push(currentRoute);
      return removeUnacknowledgedNativePointers(events, currentRoute);
    };
    const handle: NodeTerminalHandle = {
      open: () => ({ outcome: "opened" }),
      read: () => {
        readStarted.resolve();
        return readGate.promise.then(() => ({ outcome: "input", input: "\u001b[<0;3;2M" }));
      },
      close: () => ({ outcome: "closed" }),
    };
    const modeController: ModeController = { read: () => "disabled", set: () => undefined };
    const writer = new SerializedWriter({
      write: (bytes, offset) => ({
        status: "accepted",
        acceptedBytes: bytes.byteLength - offset,
      }),
      close: () => undefined,
    });
    const session = new TerminalSession({
      initialModes: [],
      modes: new ModeLeaseManager(modeController),
      parser: new TerminalInputDecoder({ routeGeneration: terminalRoute.routeGeneration }),
      routeGeneration: terminalRoute.routeGeneration,
      surfaceId: "app-input-admission-test",
      writer,
    });
    const probes = new ProbeBroker({
      ledger: capabilities,
      parserLeases: {
        acquire: (context) => Object.freeze({ ...context, release: () => undefined }),
      },
      querySink: { send: () => undefined },
    });
    const teardownScheduler: NodeHostTeardownScheduler = {
      schedule: () => ({ expired: NEVER, cancel: () => undefined }),
    };
    const host = new NodeTerminalHost({
      adapter: POSIX_TTY_ADAPTER,
      capabilities,
      clock: { now: () => 10 },
      handle,
      probes,
      route: routeConfiguration(terminalRoute),
      session,
      teardown: { scheduler: teardownScheduler, timeoutMs: 100 },
    });
    const app = createTerminalApp({
      host,
      interaction: createFacadeInteractionHost({}, { columns: 80, rows: 24 }, "1"),
      profile: { kind: "terminfo", name: "xterm-256color" },
      resourceProfile: normalizeTerminalResourceProfile({
        profileId: "app-input-admission-test",
        revision: "0.1",
        outputBytes: 1_048_576,
        terminalOperations: 4_096,
        writeBoundaries: 4_096,
      }),
      render: () => frame("1", "1   "),
    });
    app.setInputAdmissionPolicy(policy);

    await app.start();
    const pendingStep = app.step();
    await readStarted.promise;
    capabilities.beginRoute("next-route", "2", "1");
    readGate.resolve();
    const step = await pendingStep;

    expect(step.input.events).toEqual([]);
    expect(policyRoutes).toEqual([{ route: "next-route", routeGeneration: "2", epoch: "1" }]);
    await app.close();
  });
});

function route(): RouteEvidence {
  return {
    routeId: "app-route",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "declared-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

function routeConfiguration(routeEvidence: RouteEvidence): PosixTtyRouteConfiguration {
  return {
    kind: "posix-tty",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: routeEvidence,
    profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
  };
}

function removeUnacknowledgedNativePointers(
  events: readonly InputParserEvent[],
  currentRoute: TerminalAppInputRouteIdentity,
): readonly InputParserEvent[] {
  const admission: Readonly<{
    readonly owner: "host" | "native";
    readonly lease: "acknowledged" | "not-required" | "unacknowledged";
  }> = { owner: "native", lease: "unacknowledged" };
  const admitted = events.filter(
    (event) =>
      event.type !== "mouse" ||
      (event.routeGeneration === currentRoute.routeGeneration &&
        (admission.owner === "host" || admission.lease !== "unacknowledged")),
  );
  return admitted.length === events.length ? events : Object.freeze(admitted);
}
