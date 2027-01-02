import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  InputInteractionHost,
  type NodeHostWriteReceipt,
  type NativeOutputWatermark,
  type NativeAppliedCommit,
  type NativeCommitContext,
  type NativeCommitEvidence,
  type NativeCapabilitySnapshot,
  type NativeOutputProfile,
  type NativeTerminalModes,
} from "../src/host/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { createNativeFacadeBridge, trackNativeRoot } from "../src/native-facade.ts";
import { nativeCommitContext as productionNativeCommitContext } from "../src/native-facade-context.ts";

import {
  handleNativeFacadeCommitAcknowledged,
  registerNativeFacadeCommit,
  type NativeFacadePendingCommit,
} from "../src/native-facade-commit.ts";

import {
  createNativeOutputHost,
  nativeCommitContext,
  nativeInteractionArtifacts,
  nativeOutputReceipt,
  recoveryFacadeFixture,
  renderContext,
  directSource,
  fakeDirectOutput,
  sourceWithSubscribeFailure,
} from "./native-facade-fixtures.ts";
import {
  element,
  FakeNativeSession,
  FramedFakeNativeSession,
  requireNativeOutputWatermark,
} from "./native-facade-fake-session.ts";

import { requireArtifactPreparation, requireError, overlayTree } from "./native-facade-support.ts";

function appliedRootCommit(): {
  readonly context: NativeCommitContext;
  readonly applied: NativeAppliedCommit;
} {
  const context = { ...nativeCommitContext("1", "1"), frame: "frame-1" };
  const witness = {
    transaction: "1",
    sessionGeneration: context.sessionGeneration,
    sceneRevision: context.sceneRevision,
    rootEpoch: context.rootEpoch,
    columns: context.columns,
    rows: context.rows,
  };
  const applied = {
    ...witness,
    frame: context.frame,
    geometry: { geometryHash: "geometry-1", placements: [], hitRegions: [], witness },
  };
  return { context, applied };
}

describe("native public facade bridge", () => {
  it("commits source updates and suppresses duplicate resizes through one native session", async () => {
    const listener = { current: null as (() => void) | null };
    const fixture = directSource(listener);
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...fixture,
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    expect(session.commits).toHaveLength(1);
    listener.current?.();
    await bridge.flush();
    expect(session.commits).toHaveLength(2);

    // The host re-renders at the new viewport; the facade only waits for that commit.
    bridge.resize(40, 20);
    fixture.commit(undefined, { columns: 40, rows: 20 });
    await bridge.flush();
    expect(session.commits).toHaveLength(3);
    expect(session.resizes).toEqual([
      [80, 24],
      [40, 20],
    ]);

    bridge.resize(40, 20);
    await bridge.flush();
    expect(session.commits).toHaveLength(3);
    expect(session.resizes).toEqual([
      [80, 24],
      [40, 20],
    ]);
    expect(session.isDisposed()).toBe(false);
    await bridge.dispose();
    expect(session.isDisposed()).toBe(true);
    expect(bridge.disposed).toBe(true);
  });

  // A size the app chose itself: nothing may be kept for it that fills up in a long session.
  it("takes 5,000 sizes from the app through one session", async () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    interaction.replaceArtifacts(nativeInteractionArtifacts());
    const fixture = directSource({ current: null });
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...fixture,
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
    });
    await bridge.start();
    for (let change = 0; change < 5_000; change += 1) {
      const viewport = { columns: 80, rows: 23 + (change % 2) };
      bridge.resize(viewport.columns, viewport.rows);
      fixture.commit(undefined, viewport);
      await bridge.flush();
    }
    expect(session.resizes).toHaveLength(5_001);
    await bridge.dispose();
  });

  it("admits startup viewport evidence once when a root commit source is present", async () => {
    const session = new FakeNativeSession();
    const tracked = trackNativeRoot(() => fakeDirectOutput({ nativeFrameId: "startup" }));
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      sessionFactory: () => session,
    });

    bridge.resize(120, 40);
    await bridge.start();

    expect(session.resizes).toEqual([[120, 40]]);
    await bridge.dispose();
  });

  it("detaches from a caller-owned native session without disposing it", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      sessionOwnership: "caller",
    });

    await bridge.start();
    await bridge.dispose();

    expect(session.isDisposed()).toBe(false);
    session.dispose();
  });

  it("validates bridge health before ignoring a duplicate resize", async () => {
    const listener = { current: null as (() => void) | null };
    const fixture = directSource(listener);
    const renderFailure = new Error("duplicate resize health check failed");
    let styleNodes = () => fixture.source.direct.styleNodes();
    // A reconcile failure that records a runtime failure without disposing the bridge.
    const direct = { ...fixture.source.direct, styleNodes: () => styleNodes() };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...fixture,
      source: { ...fixture.source, direct },
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    styleNodes = () => {
      throw renderFailure;
    };
    listener.current?.();
    await expect(bridge.whenIdle()).rejects.toThrow(renderFailure.message);

    expect(() => bridge.resize(80, 24)).toThrow(renderFailure.message);
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);
    await bridge.dispose();
  });

  it("starts native output from prepared artifacts before the first public commit", async () => {
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot(() =>
      fakeDirectOutput({ artifacts, nativeFrameId: "initial" }),
    );
    const output = tracked.renderRoot(element, renderContext);
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    const published = vi.spyOn(interaction, "replaceArtifacts");
    const session = new FramedFakeNativeSession();
    const fixture = createNativeOutputHost();
    fixture.host.enableNativeOutputAuthority();
    await fixture.host.open();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      interaction,
      routeGeneration: "1",
      sessionFactory: () => session,
      nativeOutputAuthority: true,
      onOutput: (bytes, watermark) => fixture.host.writeNativeOutput(bytes, watermark),
      onNativeRootPrepared: fixture.host.stageNativeOutputCorrelation,
      onNativeRootAborted: fixture.host.cancelNativeOutputCorrelation,
      onNativeOutputReady: fixture.host.markNativeOutputReady,
      onNativeOutputCorrelation: fixture.host.bindNativeOutputCorrelation,
      onNativeOutputComplete: fixture.host.acknowledgeNativeOutput,
    });

    output.onPrepare?.();
    expect(interaction.artifacts).toBeNull();
    await bridge.start();
    expect(interaction.artifacts).toBeNull();
    expect(published).not.toHaveBeenCalled();

    const preparation = requireArtifactPreparation(interaction.prepareArtifacts(artifacts));
    expect(interaction.commitArtifacts(preparation)).toEqual({ ok: true, value: true });
    output.onCommit?.();
    await bridge.whenIdle();

    expect(published).toHaveBeenCalledTimes(1);
    await bridge.dispose();
    await fixture.host.close();
  });

  it("passes the negotiated native color profile without interaction artifacts", async () => {
    const session = new FakeNativeSession();
    const profile: NativeOutputProfile = {
      kind: "terminfo",
      name: "xterm-256color",
      colorDepth: "ansi256",
      noColor: false,
      osc8: true,
    };
    const capabilities: NativeCapabilitySnapshot = {
      routeGeneration: "1",
      evidence: [
        {
          feature: "sync-output",
          state: "observed",
          source: "probe",
          routeGeneration: "1",
          recognition: "confirmed",
          conflict: false,
        },
      ],
    };
    const modes: NativeTerminalModes = {
      alternateScreen: true,
      bracketedPaste: false,
      cursor: true,
      mouse: false,
    };
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      styleEnvironment: { colorDepth: "ansi16", noColor: true },
      profile,
      capabilitySnapshot: () => capabilities,
      modes,
    });

    await bridge.start();

    expect(session.contexts).toHaveLength(1);
    // The direct root commits its first frame as epoch 1 before the facade starts.
    expect(session.contexts[0]).toMatchObject({
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 80,
      rows: 24,
      colorDepth: "ansi16",
      noColor: true,
      profile,
      capabilitySnapshot: capabilities,
      modes,
    });
    await bridge.dispose();
  });

  it("publishes generation-scoped focus evidence from committed artifacts", () => {
    const artifacts = nativeInteractionArtifacts();
    const focused = Object.freeze({
      ...artifacts,
      accessibility: Object.freeze({ ...artifacts.accessibility, focusedNodeId: "1" }),
    });
    const bindings = [{ publicNode: "1", nativeNode: "2", generation: "7" }];
    const context = productionNativeCommitContext({
      artifacts: focused,
      preparedRoot: null,
      rootEpoch: 1n,
      viewport: { columns: 80, rows: 24 },
      targetBindings: bindings,
      styleEnvironment: {},
      profile: undefined,
      capabilitySnapshot: undefined,
      modes: undefined,
    });
    expect(context.styleStates).toEqual([{ node: "2", generation: "7", focus: true }]);

    const cleared = productionNativeCommitContext({
      artifacts: artifacts,
      preparedRoot: null,
      rootEpoch: 2n,
      viewport: { columns: 80, rows: 24 },
      targetBindings: bindings,
      styleEnvironment: {},
      profile: undefined,
      capabilitySnapshot: undefined,
      modes: undefined,
    });
    expect(cleared.styleStates).toEqual([{ node: "2", generation: "7", focus: false }]);
  });

  it("continues discarding an aborted commit when its cancellation observer throws", async () => {
    const { context, applied } = appliedRootCommit();
    const pending = Object.freeze({ bytes: Uint8Array.of(1), context });
    const pendingCommits = new Map([["1", pending]]);
    const queued: boolean[] = [];
    const output = {
      removeRootEpoch: vi.fn<(rootEpoch: string) => void>(),
      queue: vi.fn<
        (
          _watermark: NativeOutputWatermark,
          discard?: boolean,
        ) => Promise<{ readonly watermarkSettled: boolean }>
      >((_watermark, discard = false) => {
        queued.push(discard);
        return Promise.resolve({ watermarkSettled: true });
      }),
      settle: vi.fn<(watermark?: NativeOutputWatermark) => void>(),
      remember: vi.fn<(watermark: NativeOutputWatermark) => void>(),
    };
    const cancellationFailure = new Error("cancel observer failed");

    await expect(
      handleNativeFacadeCommitAcknowledged({
        acknowledgement: { accepted: true, transaction: "1" },
        applied,
        abortedRootEpochs: new Set(["1"]),
        pendingCommits,
        output,
        onNativeOutputCorrelation: undefined,
        onNativeRootAborted: () => {
          throw cancellationFailure;
        },
        disposed: () => false,
        failure: () => null,
        currentArtifacts: nativeInteractionArtifacts(),
        deferPublicationUntilCommit: false,
        interaction: undefined,
        onPublished: vi.fn<(commit: NativeCommitEvidence) => void>(),
        pendingPublications: [],
        routeBridge: null,
        nativeRecoveryTransactions: new Set(["1"]),
        recoverableOutputFailure: () => null,
        clearRecoverableOutputFailure: vi.fn<() => void>(),
      }),
    ).rejects.toBe(cancellationFailure);

    expect(queued).toEqual([true]);
    expect(output.removeRootEpoch).toHaveBeenCalledWith("1");
    expect(output.settle).toHaveBeenCalledOnce();
    expect(pendingCommits).toEqual(new Map());
  });

  it("ignores a recovery admission that races an aborted retained commit", () => {
    const pending = Object.freeze({
      bytes: Uint8Array.of(1),
      context: nativeCommitContext("1", "1"),
    }) satisfies NativeFacadePendingCommit;
    const pendingCommits = new Map([["1", pending]]);
    const abortedRecoveryTransactions = new Set(["1"]);

    expect(
      registerNativeFacadeCommit(
        "2",
        [],
        pendingCommits,
        undefined,
        "1",
        new Set(),
        abortedRecoveryTransactions,
      ),
    ).toBe(false);
    expect(abortedRecoveryTransactions).toEqual(new Set());
    expect(pendingCommits).toEqual(new Map([["1", pending]]));
  });

  it("places overlays in the commit that changes the tree, once per change", async () => {
    const viewport = { columns: 20, rows: 4 };
    const fixture = directSource({ current: null }, overlayTree("background"), viewport);
    const session = new FakeNativeSession();
    const writes: Uint8Array[] = [];
    const bridge = createNativeFacadeBridge({
      ...fixture,
      viewport,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        return nativeOutputReceipt(bytes, writes.length);
      },
    });

    await fixture.ready;
    await bridge.start();
    expect(session.contexts).toHaveLength(1);
    expect(writes).toHaveLength(1);

    fixture.commit(overlayTree("background updated"));
    await bridge.whenIdle();
    expect(session.contexts).toHaveLength(2);

    fixture.commit();
    await bridge.whenIdle();
    expect(session.contexts).toHaveLength(3);
    const [empty, first, later] = session.contexts;
    // React has the overlay already, but this frame was made before it.
    expect(empty?.overlays).toBeUndefined();
    const root = first?.overlays?.[0];
    expect(root).toMatchObject({ kind: "retained", owner: "4", retainedRoot: "4" });
    expect(root).toHaveProperty("placement", { kind: "within" });
    expect(later?.overlays).toEqual(first?.overlays);
    expect(session.contexts.some((context) => context.fullFrame === true)).toBe(false);
    await bridge.dispose();
  });

  it("diffs a scene that removes retained nodes against the presented frame", async () => {
    const viewport = { columns: 20, rows: 8 };
    const rows = Array.from({ length: 8 }, (_, index) =>
      createElement("text", { key: index }, `row ${index}`),
    );
    const fixture = directSource({ current: null }, createElement("view", null, ...rows), viewport);
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...fixture,
      viewport,
      sessionFactory: () => session,
    });

    await fixture.ready;
    await bridge.start();
    fixture.commit(createElement("view", null, createElement("text", null, "short")));
    await bridge.whenIdle();

    expect(session.contexts).toHaveLength(2);
    expect(session.contexts[0]?.fullFrame).not.toBe(true);
    expect(session.contexts[1]?.fullFrame).not.toBe(true);
    await bridge.dispose();
  });

  it("replays an artifact-less commit after uncertain native output", async () => {
    const listener = { current: null as (() => void) | null };
    const errors: unknown[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onError: (error) => {
        errors.push(error);
      },
    });

    await bridge.start();
    session.failNextDrainWithRecovery = true;
    listener.current?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(session.commits[2]).not.toEqual(session.commits[1]);
    expect(session.contexts[2]).toMatchObject({
      fullFrame: true,
      recoveryOfTransaction: "2",
    });
    expect(errors).toHaveLength(1);
    expect(bridge.lastError).toBe(null);
    expect(session.isDisposed()).toBe(false);
    await bridge.dispose();
  });

  it("preserves an output observer failure cause through facade startup", async () => {
    const observerFailure = new Error("native output correlation observer failed");
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onNativeOutputCorrelation: () => {
        throw observerFailure;
      },
    });

    const failure = requireError(await bridge.start().catch((error: unknown) => error));
    expect(failure.cause).toBe(observerFailure);
    expect(failure.message).toBe(
      "native commit admission observer failed: native output correlation observer failed",
    );
    expect(failure.name).toBe("NativeCommitAdmissionObserverError");
    expect(bridge.lastError).toBe(failure);
    await expect(bridge.waitForFailure()).rejects.toBe(failure);
    await bridge.dispose();
  });

  it.each(["throw", "reject"] as const)(
    "disposes every native facade resource after recovery admission %s",
    async (recoveryAdmission) => {
      const fixture = recoveryFacadeFixture(recoveryAdmission);

      await fixture.bridge.start();
      fixture.session.failNextDrainWithRecovery = true;
      fixture.listener.current?.();

      await expect(fixture.bridge.whenIdle()).rejects.toThrow(/recovery/iu);
      await Promise.allSettled([fixture.bridge.dispose(), fixture.bridge.dispose()]);

      expect(fixture.bridge.started).toBe(false);
      expect(fixture.bridge.disposed).toBe(true);
      expect(fixture.bridge.session).toBe(null);
      expect(fixture.session.isDisposed()).toBe(true);
      expect(fixture.session.disposeCalls()).toBe(1);
      expect(fixture.cancelPendingDispatches).toHaveBeenCalledTimes(1);
      expect(fixture.ingressEvents).toEqual(["attach", "stop", "remove"]);
      expect(fixture.listener.current).toBe(null);
    },
  );

  it("disposes every native facade resource after recovery publication fails", async () => {
    const fixture = recoveryFacadeFixture("accept");

    await fixture.bridge.start();
    const artifacts = fixture.interaction.artifacts;
    vi.spyOn(fixture.interaction, "artifacts", "get")
      .mockReturnValueOnce(artifacts)
      .mockReturnValueOnce(artifacts)
      .mockReturnValue(null);
    fixture.session.failNextDrainWithRecovery = true;
    fixture.listener.current?.();

    const failure = requireError(await fixture.bridge.whenIdle().catch((error: unknown) => error));
    expect(failure.message).toBe(
      "native commit admission observer failed: publish current native target evidence before routing the event",
    );
    expect(failure.name).toBe("NativeCommitAdmissionObserverError");
    expect(requireError(failure.cause).message).toBe(
      "publish current native target evidence before routing the event",
    );
    await Promise.allSettled([fixture.bridge.dispose(), fixture.bridge.dispose()]);

    expect(fixture.bridge.started).toBe(false);
    expect(fixture.bridge.disposed).toBe(true);
    expect(fixture.bridge.session).toBe(null);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.session.disposeCalls()).toBe(1);
    expect(fixture.cancelPendingDispatches).toHaveBeenCalledTimes(1);
    expect(fixture.ingressEvents).toEqual(["attach", "stop", "remove"]);
    expect(fixture.listener.current).toBe(null);
  });

  it("waits for native startup before disposing a pre-close bridge", async () => {
    const outputStarted = Promise.withResolvers<void>();
    const releaseOutput = Promise.withResolvers<void>();
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: async (bytes) => {
        outputStarted.resolve();
        await releaseOutput.promise;
        return nativeOutputReceipt(bytes, 1);
      },
    });

    const starting = bridge.start();
    await outputStarted.promise;
    const disposing = bridge.dispose();
    expect(session.isDisposed()).toBe(false);
    releaseOutput.resolve();

    await expect(starting).resolves.toBeUndefined();
    await expect(disposing).resolves.toBeUndefined();
    expect(session.isDisposed()).toBe(true);
  });

  it("rolls back every native resource when source subscription fails", async () => {
    const session = new FakeNativeSession();
    const failure = new Error("source subscription failed");
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      source: sourceWithSubscribeFailure(failure),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await expect(bridge.start()).rejects.toBe(failure);
    expect(session.isDisposed()).toBe(true);
    expect(bridge.session).toBe(null);
    expect(bridge.disposed).toBe(true);
  });

  it("drains output produced by a source-triggered native reconcile before idle", async () => {
    const listener = { current: null as (() => void) | null };
    const output: number[] = [];
    const watermarks: NativeOutputWatermark[] = [];
    const session = new FakeNativeSession();
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      ...directSource(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, watermark): NodeHostWriteReceipt => {
        const applied = requireNativeOutputWatermark(watermark);
        watermarks.push(applied);
        output.push(bytes.byteLength);
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });

    await bridge.start();
    listener.current?.();
    await bridge.whenIdle();

    expect(output).toEqual([1, 1]);
    expect(watermarks).toEqual([
      { transaction: "1", frame: "1", rootEpoch: "1" },
      { transaction: "2", frame: "2", rootEpoch: "2" },
    ]);
    expect(session.pendingOutput()).toBe(0);
  });
});
