import { describe, expect, it, vi } from "vitest";

import {
  InputInteractionHost,
  type InputInteractionArtifactPreparation,
  type NodeTerminalNativeInputIngress,
  type NodeHostWriteReceipt,
  type NativeInputRecord,
  type NativeOutputWatermark,
  createNativeInteractionRouteBridge,
  type NativeAppliedCommit,
  type NativeCommitContext,
  type NativeCommitEvidence,
  type NativeCapabilitySnapshot,
  type NativeOutputProfile,
  type NativeTerminalModes,
} from "@sytui/host-node";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import { Overlay, Text, View } from "@sytui/jsx";
import {
  attachNativeFacade,
  createNativeFacadeBridge,
  trackNativeRoot,
} from "../src/native-facade.ts";
import { createSytuiRenderRoot } from "../src/index.ts";
import { nativeCommitContext as productionNativeCommitContext } from "../src/native-facade-context.ts";
import {
  admitNativeInput,
  feedNativeInput,
  routeNativeInput,
  routeNativeInputRecords,
  type PendingNativeInput,
} from "../src/native-facade-input.ts";
import { drainNativeFacadeOutput } from "../src/native-facade-output.ts";
import {
  flushPendingNativePublications,
  handleNativeFacadeCommitAcknowledged,
  registerNativeFacadeCommit,
  type NativeFacadePendingCommit,
} from "../src/native-facade-commit.ts";
import type { SytuiApp, SytuiAppSnapshot, SytuiRenderRoot } from "../src/facade-types.ts";
import type { SytuiCellFrame, UIElement } from "../src/public-types.ts";
import {
  AbortAfterNativeAdmissionSession,
  appFixture,
  createNativeOutputHost,
  element,
  encodedNativeKey,
  FakeNativeSession,
  FramedFakeNativeSession,
  nativeCommitContext,
  nativeFrame,
  nativeFrameForRootKey,
  nativeInputEvidence,
  nativeInputKey,
  nativeInputKeyRecord,
  nativeInteractionArtifacts,
  nativeOutputReceipt,
  outputChunk,
  recoveryFacadeFixture,
  requireNativeIngress,
  requireNativeOutputWatermark,
  renderContext,
  ScriptedFramedNativeSession,
  type ScriptedOutputStep,
  sourceFixture,
  sourceWithSubscribeFailure,
  throwForCommitPhase,
  withTimeout,
} from "./native-facade-fixtures.ts";
import type { FrameSource } from "../src/host-source.ts";

function requireArtifactPreparation(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireError(value: unknown): Error {
  if (!(value instanceof Error)) throw new Error("expected an Error");
  return value;
}

function requireAggregateError(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected aggregate disposal failure");
  return value;
}

describe("native public facade bridge", () => {
  it("commits source updates and suppresses duplicate resizes through one native session", async () => {
    const listener = { current: null as (() => void) | null };
    const source = sourceFixture(listener);
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    expect(session.commits).toHaveLength(1);
    listener.current?.();
    await bridge.flush();
    expect(session.commits).toHaveLength(2);

    bridge.resize(40, 20);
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

  it("admits startup viewport evidence once when a root commit source is present", async () => {
    const session = new FakeNativeSession();
    const tracked = trackNativeRoot(() => ({
      nativeFrameId: "startup",
      nativeOnly: true as const,
      nativeRoot: element,
    }));
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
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
      source: sourceFixture({ current: null }),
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
    const renderFailure = new Error("duplicate resize health check failed");
    const healthyRoot = element;
    let renderRoot: () => UIElement = () => healthyRoot;
    const source = {
      ...sourceFixture(listener),
      render: (): UIElement => renderRoot(),
    };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    renderRoot = () => {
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
    const tracked = trackNativeRoot(() => ({
      artifacts,
      nativeFrameId: "initial",
      nativeOnly: true as const,
      nativeRoot: element,
    }));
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
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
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
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      styleEnvironment: { colorDepth: "ansi16", noColor: true },
      profile,
      capabilitySnapshot: () => capabilities,
      modes,
    });

    await bridge.start();

    expect(session.contexts).toHaveLength(1);
    expect(session.contexts[0]).toMatchObject({
      sessionGeneration: "1",
      sceneRevision: "0",
      rootEpoch: "0",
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
    const context = productionNativeCommitContext(
      focused,
      null,
      1n,
      { columns: 80, rows: 24 },
      bindings,
      {},
      undefined,
      undefined,
      undefined,
    );
    expect(context.styleStates).toEqual([{ node: "2", generation: "7", focus: true }]);

    const cleared = productionNativeCommitContext(
      artifacts,
      null,
      2n,
      { columns: 80, rows: 24 },
      bindings,
      {},
      undefined,
      undefined,
      undefined,
    );
    expect(cleared.styleStates).toEqual([{ node: "2", generation: "7", focus: false }]);
  });

  it("discards a superseded natural overlay output before publishing it", async () => {
    const context: NativeCommitContext = {
      ...nativeCommitContext("1", "1"),
      frame: "frame-1",
    };
    const witness = {
      transaction: "1",
      sessionGeneration: context.sessionGeneration,
      sceneRevision: context.sceneRevision,
      rootEpoch: context.rootEpoch,
      columns: context.columns,
      rows: context.rows,
    };
    const applied: NativeAppliedCommit = {
      ...witness,
      frame: context.frame,
      geometry: {
        geometryHash: "geometry-1",
        placements: [],
        witness,
      },
    };
    const pending: NativeFacadePendingCommit = Object.freeze({
      artifacts: nativeInteractionArtifacts(),
      bytes: Uint8Array.of(1),
      context,
      nativeOverlayFollowup: () => {
        throw new Error("a superseded overlay must not be rebuilt");
      },
    });
    const pendingCommits = new Map([["1", pending]]);
    const currentArtifacts = Object.freeze({
      ...nativeInteractionArtifacts(),
      sceneRevision: "2",
    });
    const queued: Array<{ readonly discard: boolean; readonly watermark: NativeOutputWatermark }> =
      [];
    const output = {
      removeRootEpoch: vi.fn<(rootEpoch: string) => void>(),
      queue: vi.fn<
        (
          watermark: NativeOutputWatermark,
          discard?: boolean,
        ) => Promise<{ readonly watermarkSettled: boolean }>
      >((watermark, discard = false) => {
        queued.push({ discard, watermark });
        return Promise.resolve({ watermarkSettled: true });
      }),
      settle: vi.fn<(watermark?: NativeOutputWatermark) => void>(),
      remember: vi.fn<(watermark: NativeOutputWatermark) => void>(),
    };
    const aborted: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const followups: NativeFacadePendingCommit[] = [];
    const superseded = vi.fn<() => void>();
    const correlations = vi.fn<(watermark: NativeOutputWatermark) => void>();
    const published = vi.fn<(commit: NativeCommitEvidence) => void>();
    const recoveryTransactions = new Set(["1"]);

    await handleNativeFacadeCommitAcknowledged({
      acknowledgement: { accepted: true, transaction: "1" },
      applied,
      abortedRootEpochs: new Set(),
      pendingCommits,
      output,
      onNativeOutputCorrelation: correlations,
      onNativeRootAborted: (correlation) => aborted.push(correlation),
      disposed: () => false,
      failure: () => null,
      currentArtifacts,
      deferPublicationUntilCommit: false,
      interaction: undefined,
      onNativeOverlaySuperseded: superseded,
      onPublished: published,
      onNativeOverlayFollowup: (followup) => followups.push(followup),
      pendingPublications: [],
      routeBridge: null,
      nativeRecoveryTransactions: recoveryTransactions,
      recoverableOutputFailure: () => null,
      clearRecoverableOutputFailure: vi.fn<() => void>(),
    });

    expect(queued).toEqual([
      {
        discard: true,
        watermark: { transaction: "1", frame: "frame-1", rootEpoch: "1" },
      },
    ]);
    expect(aborted).toEqual([{ frame: "frame-1", rootEpoch: "1" }]);
    expect(superseded).toHaveBeenCalledOnce();
    expect(correlations).not.toHaveBeenCalled();
    expect(followups).toEqual([]);
    expect(published).not.toHaveBeenCalled();
    expect(pendingCommits).toEqual(new Map());
    expect(recoveryTransactions).toEqual(new Set());
  });

  it("rechecks an overlay drain when its root aborts while output is pending", async () => {
    const context: NativeCommitContext = {
      ...nativeCommitContext("1", "1"),
      frame: "frame-1",
    };
    const witness = {
      transaction: "1",
      sessionGeneration: context.sessionGeneration,
      sceneRevision: context.sceneRevision,
      rootEpoch: context.rootEpoch,
      columns: context.columns,
      rows: context.rows,
    };
    const applied: NativeAppliedCommit = {
      ...witness,
      frame: context.frame,
      geometry: {
        geometryHash: "geometry-1",
        placements: [],
        witness,
      },
    };
    const pending = Object.freeze({
      artifacts: nativeInteractionArtifacts(),
      bytes: Uint8Array.of(1),
      context,
      nativeOverlayFollowup: () =>
        Object.freeze({
          artifacts: nativeInteractionArtifacts(),
          bytes: Uint8Array.of(2),
          context: { ...context, sceneRevision: "2" },
        }),
    }) satisfies NativeFacadePendingCommit;
    const pendingCommits = new Map([["1", pending]]);
    const abortedRootEpochs = new Set<string>();
    const outputStarted = Promise.withResolvers<void>();
    const releaseOutput = Promise.withResolvers<void>();
    const queued: Array<{ readonly discard: boolean; readonly watermark: NativeOutputWatermark }> =
      [];
    const output = {
      removeRootEpoch: vi.fn<(rootEpoch: string) => void>(),
      queue: vi.fn<
        (
          watermark: NativeOutputWatermark,
          discard?: boolean,
        ) => Promise<{ readonly watermarkSettled: boolean }>
      >(async (watermark, discard = false) => {
        queued.push({ discard, watermark });
        outputStarted.resolve();
        await releaseOutput.promise;
        return { watermarkSettled: true };
      }),
      settle: vi.fn<(watermark?: NativeOutputWatermark) => void>(),
      remember: vi.fn<(watermark: NativeOutputWatermark) => void>(),
    };
    const canceled: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const followups: NativeFacadePendingCommit[] = [];

    const handling = handleNativeFacadeCommitAcknowledged({
      acknowledgement: { accepted: true, transaction: "1" },
      applied,
      abortedRootEpochs,
      pendingCommits,
      output,
      onNativeOutputCorrelation: undefined,
      onNativeRootAborted: (correlation) => canceled.push(correlation),
      disposed: () => false,
      failure: () => null,
      currentArtifacts: nativeInteractionArtifacts(),
      deferPublicationUntilCommit: false,
      interaction: undefined,
      onNativeOverlayFollowup: (followup) => followups.push(followup),
      onPublished: vi.fn<(commit: NativeCommitEvidence) => void>(),
      pendingPublications: [],
      routeBridge: null,
      nativeRecoveryTransactions: new Set(["1"]),
      recoverableOutputFailure: () => null,
      clearRecoverableOutputFailure: vi.fn<() => void>(),
    });

    await outputStarted.promise;
    abortedRootEpochs.add("1");
    releaseOutput.resolve();
    await handling;

    expect(queued).toHaveLength(1);
    expect(queued[0]?.discard).toBe(true);
    expect(output.removeRootEpoch).toHaveBeenCalledWith("1");
    expect(canceled).toEqual([{ frame: "frame-1", rootEpoch: "1" }]);
    expect(followups).toEqual([]);
    expect(pendingCommits).toEqual(new Map());
  });

  it("continues discarding an aborted commit when its cancellation observer throws", async () => {
    const context: NativeCommitContext = {
      ...nativeCommitContext("1", "1"),
      frame: "frame-1",
    };
    const witness = {
      transaction: "1",
      sessionGeneration: context.sessionGeneration,
      sceneRevision: context.sceneRevision,
      rootEpoch: context.rootEpoch,
      columns: context.columns,
      rows: context.rows,
    };
    const applied: NativeAppliedCommit = {
      ...witness,
      frame: context.frame,
      geometry: { geometryHash: "geometry-1", placements: [], witness },
    };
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

  it("diffs an admitted overlay follow-up against the presented frame", async () => {
    const renderRoot = createSytuiRenderRoot({
      defaultViewport: { columns: 20, rows: 4 },
    });
    const tracked = trackNativeRoot(renderRoot);
    const root = View({
      children: [
        Text({ text: "background" }),
        Overlay({ layer: "modal", children: Text({ text: "overlay" }) }),
      ],
    });
    const rendered = tracked.renderRoot(root, {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 20, rows: 4 },
      },
    });
    const session = new FakeNativeSession();
    const writes: Uint8Array[] = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 20, rows: 4 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        return nativeOutputReceipt(bytes, writes.length);
      },
    });

    rendered.onPrepare?.();
    rendered.onCommit?.();
    await bridge.start();

    expect(session.contexts).toHaveLength(2);
    expect(session.contexts[0]?.fullFrame).not.toBe(true);
    expect(session.contexts[1]?.fullFrame).not.toBe(true);
    expect(writes).toHaveLength(1);
    await bridge.dispose();
  });

  it("reuses a stable admitted overlay plan for an incremental background update", async () => {
    const renderRoot = createSytuiRenderRoot({ defaultViewport: { columns: 20, rows: 4 } });
    const tracked = trackNativeRoot(renderRoot);
    const context = {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 20, rows: 4 },
      },
    };
    const session = new FakeNativeSession();
    const writes: Uint8Array[] = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 20, rows: 4 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        return nativeOutputReceipt(bytes, writes.length);
      },
    });
    const render = (background: string): void => {
      const output = tracked.renderRoot(
        View({
          children: [
            Text({ text: background }),
            Overlay({ layer: "modal", children: Text({ text: "overlay" }) }),
          ],
        }),
        context,
      );
      output.onPrepare?.();
      output.onCommit?.();
    };

    render("background");
    await bridge.start();
    render("background updated");
    await bridge.whenIdle();

    expect(session.contexts).toHaveLength(3);
    expect(session.contexts[0]?.fullFrame).not.toBe(true);
    expect(session.contexts[1]?.fullFrame).not.toBe(true);
    expect(session.contexts[2]?.fullFrame).not.toBe(true);
    expect(session.contexts[2]?.overlays).toEqual(session.contexts[1]?.overlays);
    expect(session.commits[2]).not.toEqual(session.commits[1]);
    expect(writes).toHaveLength(2);
    await bridge.dispose();
  });

  it("diffs a scene that removes retained nodes against the presented frame", async () => {
    const renderRoot = createSytuiRenderRoot({ defaultViewport: { columns: 20, rows: 8 } });
    const tracked = trackNativeRoot(renderRoot);
    const context = {
      ...renderContext,
      interaction: { ...renderContext.interaction, viewport: { columns: 20, rows: 8 } },
    };
    const initialOutput = tracked.renderRoot(
      View({ children: Array.from({ length: 8 }, (_, index) => Text({ text: `row ${index}` })) }),
      context,
    );
    const session = new FakeNativeSession();
    const source = sourceFixture({ current: null });
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 20, rows: 8 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
    });

    initialOutput.onPrepare?.();
    initialOutput.onCommit?.();
    await bridge.start();

    const shorterOutput = tracked.renderRoot(
      View({ children: [Text({ text: "short" })] }),
      context,
    );
    shorterOutput.onPrepare?.();
    shorterOutput.onCommit?.();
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
      source: sourceFixture(listener),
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
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onNativeOutputCorrelation: () => {
        throw observerFailure;
      },
    });

    const failure = requireError(await bridge.start().catch((error: unknown) => error));
    expect(failure.cause).toBe(observerFailure);
    expect(failure.message).toBe(
      "native commit admission observer failed: <unprintable thrown value>",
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
      "native commit admission observer failed: <unprintable thrown value>",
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
      source: sourceFixture({ current: null }),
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
      source: sourceFixture(listener),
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
      { transaction: "1", frame: "native-1", rootEpoch: "0" },
      { transaction: "2", frame: "native-2", rootEpoch: "0" },
    ]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("does not resolve public idle before a delayed native commit completes", async () => {
    const listener = { current: null as (() => void) | null };
    const output: number[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, _watermark): NodeHostWriteReceipt => {
        output.push(...bytes.subarray(0, 1));
        return nativeOutputReceipt(bytes, output.length);
      },
    });

    await bridge.start();
    session.delayNextCommit = true;
    listener.current?.();
    const idle = bridge.whenIdle();
    let settled = false;
    void idle.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(session.commits).toHaveLength(2);
    expect(session.pendingEvents()).toBe(1);
    expect(settled).toBe(false);

    session.releaseDelayedCommit();
    await idle;
    expect(output).toEqual([1, 2]);
    expect(session.pendingEvents()).toBe(0);
    await bridge.dispose();
  });

  it("refuses a legacy session when native output owns the physical writer", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      nativeOutputAuthority: true,
      onOutput: (bytes, _watermark) => nativeOutputReceipt(bytes, 1),
    });

    await expect(bridge.start()).rejects.toMatchObject({
      code: "SYTUI_NATIVE_API_UNSUPPORTED",
    });
    expect(String(bridge.lastError)).toContain("framed native session API");
    expect(session.isDisposed()).toBe(true);
  });

  it("accumulates short framed output chunks before one physical write", async () => {
    const session = new ScriptedFramedNativeSession([
      {
        peek: outputChunk([0x41, 0x42, 0x43], 0),
        drain: outputChunk([0x41], 0),
      },
      {
        peek: outputChunk([0x42, 0x43], 1),
        drain: outputChunk([0x42], 1),
      },
      {
        peek: outputChunk([0x43], 2),
        drain: outputChunk([0x43], 2),
      },
    ]);
    const writes: Uint8Array[] = [];
    const watermarks: NativeOutputWatermark[] = [];

    await drainNativeFacadeOutput({
      onOutput: (bytes, watermark) => {
        writes.push(bytes);
        watermarks.push(requireNativeOutputWatermark(watermark));
        return nativeOutputReceipt(bytes, writes.length);
      },
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
    });

    expect(writes).toEqual([Uint8Array.from([0x41, 0x42, 0x43])]);
    expect(watermarks).toEqual([{ transaction: "1", frame: "public-1", rootEpoch: "7" }]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("does not physically write malformed framed output fragments", async () => {
    const malformed: readonly (readonly ScriptedOutputStep[])[] = [
      [
        {
          peek: outputChunk([0x41, 0x42], 0, 2),
          drain: outputChunk([0x41], 1, 2),
        },
      ],
      [
        {
          peek: outputChunk([0x41], 0, 2),
          drain: outputChunk([0x41], 0, 2),
        },
        {
          peek: outputChunk([0x42], 0, 2),
          drain: outputChunk([0x42], 0, 2),
        },
      ],
      [
        {
          peek: outputChunk([0x41], 0, 1),
          drain: outputChunk([0x42], 0, 1),
        },
      ],
    ];
    for (const steps of malformed) {
      const session = new ScriptedFramedNativeSession(steps);
      const writes: Uint8Array[] = [];
      await expect(
        drainNativeFacadeOutput({
          onOutput: (bytes, _watermark) => {
            writes.push(bytes);
            return nativeOutputReceipt(bytes, writes.length);
          },
          outputSequence: 0,
          session,
          setOutputSequence: () => undefined,
        }),
      ).rejects.toThrow(/framed output (?:chunk|record)/u);
      expect(writes).toEqual([]);
    }
  });

  it("keeps a later commit-framed output record behind its own watermark", async () => {
    const session = new FramedFakeNativeSession();
    session.commitWithContext(new Uint8Array(), nativeCommitContext("public-1", "7"));
    session.commitWithContext(new Uint8Array(), nativeCommitContext("public-2", "7"));
    const seen: NativeOutputWatermark[] = [];
    let sequence = 0;
    const drain = (watermark: NativeOutputWatermark) =>
      drainNativeFacadeOutput({
        onOutput: (bytes, outputWatermark) => {
          const applied = requireNativeOutputWatermark(outputWatermark);
          seen.push(applied);
          return nativeOutputReceipt(bytes, ++sequence);
        },
        outputSequence: sequence,
        session,
        setOutputSequence: (next) => {
          sequence = next;
        },
        watermark,
      });

    await drain({ transaction: "1", frame: "public-1", rootEpoch: "7" });
    expect(seen).toEqual([{ transaction: "1", frame: "public-1", rootEpoch: "7" }]);
    expect(session.pendingOutput()).toBe(1);

    await drain({ transaction: "2", frame: "public-2", rootEpoch: "7" });
    expect(seen).toEqual([
      { transaction: "1", frame: "public-1", rootEpoch: "7" },
      { transaction: "2", frame: "public-2", rootEpoch: "7" },
    ]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("reports an unsettled watermark when a later output record is queued", async () => {
    const session = new ScriptedFramedNativeSession([
      {
        peek: outputChunk([0x42], 0, 1, {
          transaction: "2",
          frame: "public-2",
        }),
        drain: outputChunk([0x42], 0, 1, {
          transaction: "2",
          frame: "public-2",
        }),
      },
    ]);

    const earlier = await drainNativeFacadeOutput({
      onOutput: () => nativeOutputReceipt(Uint8Array.of(0x41), 1),
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
      watermark: { transaction: "1", frame: "public-1", rootEpoch: "7" },
    });
    expect(earlier.watermarkSettled).toBe(false);

    const later = await drainNativeFacadeOutput({
      onOutput: (bytes) => nativeOutputReceipt(bytes, 1),
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
      watermark: { transaction: "2", frame: "public-2", rootEpoch: "7" },
    });
    expect(later.watermarkSettled).toBe(true);
  });

  it("reuses the committed public root for source-triggered native reconciliation", async () => {
    const listener = { current: null as (() => void) | null };
    let renders = 0;
    const source = sourceFixture(listener);
    const renderingSource: FrameSource<null> = {
      ...source,
      render: (): UIElement => {
        renders += 1;
        return element;
      },
    };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: renderingSource,
      viewport: { columns: 80, rows: 24 },
      rootProvider: () => element,
      sessionFactory: () => session,
    });

    await bridge.start();
    listener.current?.();
    await bridge.whenIdle();

    expect(renders).toBe(0);
    await bridge.dispose();
  });

  it("waits for a committed root before applying delayed source and viewport work", async () => {
    const listener = { current: null as (() => void) | null };
    const source = sourceFixture(listener);
    const firstRoot = element;
    const secondRoot: UIElement = Object.freeze({ ...element, key: "second" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.5" },
      frameId: "1",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const rootPublications: string[] = [];
    tracked.subscribe((commit) => rootPublications.push(commit.phase));
    const firstOutput = tracked.renderRoot(firstRoot, {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 80, rows: 24 },
      },
    });
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      interaction,
      sessionFactory: () => session,
    });
    firstOutput.onCommit?.();

    await bridge.start();
    expect(session.commits).toHaveLength(1);
    expect(session.lastAppliedCommit()?.frame).toBe("1");
    expect(rootPublications).toEqual(["committed"]);
    expect(tracked.rootProvider()).toBe(firstRoot);
    bridge.resize(80, 24);
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);
    expect(rootPublications).toEqual(["committed"]);
    expect(tracked.rootProvider()).toBe(firstRoot);

    bridge.resize(40, 20);
    listener.current?.();
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);
    expect(rootPublications).toEqual(["committed"]);

    const secondOutput = tracked.renderRoot(secondRoot, {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 40, rows: 20 },
      },
    });
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);

    secondOutput.onCommit?.();
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(2);
    expect(session.resizes).toEqual([
      [80, 24],
      [40, 20],
    ]);
    expect(rootPublications).toEqual(["committed", "committed"]);
    expect(tracked.rootProvider()).toBe(secondRoot);
    await bridge.dispose();
  });

  it("routes native input through the public interaction host", async () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    const commandsSeen: string[] = [];
    const interaction = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
    });

    await bridge.start();
    session.enqueueInput(encodedNativeKey());
    await bridge.flush();

    expect(commandsSeen).toEqual(["activate"]);
    await bridge.dispose();
    expect(session.isDisposed()).toBe(true);
  });

  it("does not publish interaction evidence when native application is unreported", async () => {
    const commandsSeen: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const replaceArtifacts = vi.spyOn(interaction, "replaceArtifacts");
    const session = new FakeNativeSession();
    session.emitAppliedCommit = false;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
    });

    await expect(bridge.start()).rejects.toThrow("native facade startup failed");
    expect(String(bridge.lastError)).toContain(
      "native commit event is missing its applied witness",
    );
    expect(bridge.started).toBe(false);
    expect(session.isDisposed()).toBe(true);
    expect(replaceArtifacts).not.toHaveBeenCalled();
    expect(commandsSeen).toEqual([]);
    expect(replaceArtifacts).not.toHaveBeenCalled();
  });

  it("discards a stale queued native publication after a newer commit", () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    const older = nativeInputEvidence();
    const newer = Object.freeze({
      ...older,
      commit: Object.freeze({ ...older.commit, transaction: "2" }),
    });
    expect(routeBridge.publish(newer)).toEqual({ ok: true, value: true });

    const pending = [{ evidence: older, rootEpoch: "1" }];
    const published: NativeCommitEvidence[] = [];
    expect(() =>
      flushPendingNativePublications(
        {
          interaction,
          onPublished: (commit) => published.push(commit),
          pendingPublications: pending,
          routeBridge,
        },
        "1",
      ),
    ).not.toThrow();
    expect(pending).toHaveLength(0);
    expect(published).toHaveLength(0);
  });

  it("does not publish a delayed acknowledgement after native failure", async () => {
    const listener = { current: null as (() => void) | null };
    const outputStarted = Promise.withResolvers<void>();
    const releaseOutput = Promise.withResolvers<void>();
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const replaceArtifacts = vi.spyOn(interaction, "replaceArtifacts");
    const session = new FakeNativeSession();
    session.reuseCommitTransactions = true;
    let outputSequence = 0;
    let outputCompletions = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
      onOutput: async (bytes, _watermark): Promise<NodeHostWriteReceipt> => {
        outputStarted.resolve();
        await releaseOutput.promise;
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
      onNativeOutputComplete: () => {
        outputCompletions += 1;
      },
    });

    const starting = bridge.start();
    await outputStarted.promise;
    listener.current?.();
    await expect(bridge.waitForFailure()).rejects.toThrow("admission transaction collision");

    releaseOutput.resolve();
    await expect(starting).rejects.toThrow("admission transaction collision");
    expect(outputCompletions).toBe(0);
    expect(replaceArtifacts).not.toHaveBeenCalled();
    expect(session.isDisposed()).toBe(true);
    expect(bridge.started).toBe(false);
  });

  it("bounds facade close when a native route callback never settles", async () => {
    vi.useFakeTimers();
    try {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const interaction = new InputInteractionHost({
        commands: new CommandRegistry(),
        dispatcher: new EventDispatcher(),
        focus: new FocusManager(),
        hitTester: new HitTester(),
        onCommandAsync: async () => {
          entered.resolve();
          await release.promise;
        },
      });
      expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
        ok: true,
        value: true,
      });
      const session = new FakeNativeSession();
      const bridge = createNativeFacadeBridge({
        source: sourceFixture({ current: null }),
        viewport: { columns: 80, rows: 24 },
        interaction,
        routeGeneration: "native-1",
        sessionFactory: () => session,
      });
      const fixture = appFixture("closed");
      const attached = attachNativeFacade(fixture.app, bridge);

      await attached.start();
      session.enqueueInput(encodedNativeKey());
      await entered.promise;

      const closing = attached.close().catch((cause: unknown) => cause);
      await vi.advanceTimersByTimeAsync(50);
      const cause = await closing;
      expect(cause).toBeInstanceOf(Error);
      expect(String(cause)).toMatch(/callback completion is uncertain/u);
      expect(fixture.state()).toBe("closed");
      expect(session.isDisposed()).toBe(true);
      expect(bridge.session).toBe(null);

      const repeatedClose = attached.close().catch((error: unknown) => error);
      await expect(repeatedClose).resolves.toBe(cause);

      release.resolve();
      await vi.runAllTimersAsync();
      await expect(attached.close()).resolves.toMatchObject({ outcome: "failed" });
      expect(session.isDisposed()).toBe(true);
      expect(bridge.session).toBe(null);
      await interaction.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles a physical feed only on its native admission id", async () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const session = new FakeNativeSession();
    session.feedAdmission = { count: 1, admissionId: "2" };
    let pending: PendingNativeInput | null = null;
    const setPending = (next: PendingNativeInput | null): void => {
      pending = next;
    };
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    };
    const result = feedNativeInput(
      {
        session,
        routeBridge,
        pending: null,
        lastNativeCommit: commit,
        inputAdmissions: [],
        maxAdmissions: 8,
        setPending,
        rejectPending: (error: unknown): void => {
          throw error;
        },
      },
      Uint8Array.of(0x1b, 0x5b, 0x41),
    );
    expect(result).toBeInstanceOf(Promise);
    const pendingResult = Promise.resolve(result);
    const routeState = {
      routeBridge,
      get pending() {
        return pending;
      },
      inputAdmissions: [],
      consumeInterrupts: false,
      suppressNativeResize: undefined,
      setPending,
    };
    const revision = { major: 0, minor: 1 } as const;
    await routeNativeInput(routeState, { revision, events: [nativeInputKey(1n)] }, [
      {
        sequence: "1",
        admissionId: "1",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
    ]);
    await routeNativeInput(routeState, { revision, events: [nativeInputKey(2n)] }, [
      {
        sequence: "2",
        admissionId: "2",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
    ]);
    await expect(pendingResult).resolves.toMatchObject({ events: [{ type: "key" }] });
    expect(pending).toBe(null);
  });

  it("consumes a native resize echo without dispatching a second public resize", async () => {
    const resizes: Array<readonly [number, number]> = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onResize: (event) => {
        resizes.push([event.columns, event.rows]);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    await routeNativeInput(
      {
        routeBridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending: () => undefined,
      },
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "resize", sequence: 1n, columns: 100, rows: 30 }],
      },
      [
        {
          sequence: "1",
          admissionId: "1",
          transaction: "1",
          sceneRevision: "1",
          rootEpoch: "1",
        },
      ],
    );
    expect(resizes).toEqual([]);
  });

  it("rejects native input when admission witnesses are missing or mismatched", async () => {
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const state = {
      routeBridge,
      pending: null,
      inputAdmissions: [],
      consumeInterrupts: false,
      suppressNativeResize: undefined,
      setPending: () => undefined,
    };
    const batch = {
      revision: { major: 0, minor: 1 },
      events: [nativeInputKey(1n)],
    } as const;

    await expect(routeNativeInput(state, batch)).rejects.toThrow(
      "native input arrived without a complete admission watermark",
    );
    await expect(
      routeNativeInput(state, batch, [
        {
          sequence: "2",
          admissionId: "1",
          transaction: "1",
          sceneRevision: "1",
          rootEpoch: "1",
        },
      ]),
    ).rejects.toThrow("native input admission sequence does not match its event");
  });

  it("enforces the native input admission budget before routing", () => {
    const session = new FakeNativeSession();
    const state = {
      session,
      routeBridge: null,
      pending: null,
      lastNativeCommit: null,
      inputAdmissions: [],
      maxAdmissions: 2,
      setPending: () => undefined,
      rejectPending: () => undefined,
    };
    for (const count of [-1, 3, 1.5, Number.NaN]) {
      expect(() => admitNativeInput(state, () => count)).toThrow(
        "native input admission count must be within 0..2",
      );
    }
    expect(admitNativeInput(state, () => 0)).toBeUndefined();
  });

  it("routes interleaved resize and signal records by their admission identifiers", async () => {
    const signals: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onSignal: (event) => {
        signals.push(event.signal);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const session = new FakeNativeSession();
    session.feedAdmission = { count: 1, admissionId: "2" };
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    };
    let pending: PendingNativeInput | null = null;
    const setPending = (next: PendingNativeInput | null): void => {
      pending = next;
    };
    const feed = feedNativeInput(
      {
        session,
        routeBridge,
        pending: null,
        lastNativeCommit: commit,
        inputAdmissions: [],
        maxAdmissions: 8,
        setPending,
        rejectPending: (error: unknown): void => {
          throw error;
        },
      },
      Uint8Array.of(0x1b, 0x5b, 0x41),
    );
    const records: readonly NativeInputRecord[] = [
      {
        sequence: "1",
        routeGeneration: "native-source",
        event: { type: "resize", columns: 100, rows: 30, routeGeneration: "native-source" },
        target: null,
      },
      {
        sequence: "2",
        routeGeneration: "native-source",
        event: { type: "signal", signal: "interrupt", routeGeneration: "native-source" },
        target: null,
      },
    ];
    const admissions = records.map((record, index) => ({
      sequence: record.sequence,
      admissionId: String(index + 1),
      transaction: "1",
      sceneRevision: "1",
      rootEpoch: "1",
    }));
    await routeNativeInputRecords(
      {
        routeBridge,
        get pending() {
          return pending;
        },
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending,
      },
      records,
      admissions,
    );

    await expect(feed).resolves.toMatchObject({ events: [{ type: "signal" }] });
    expect(signals).toEqual(["interrupt"]);
    expect(pending).toBe(null);
  });

  it("consumes alternate-layout Ctrl-C records before the key handler", async () => {
    const keys: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: (event) => {
        keys.push(event.key);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const records = [
      nativeInputKeyRecord("1"),
      nativeInputKeyRecord("2", { key: "C", baseLayoutKey: undefined }),
      nativeInputKeyRecord("3", { key: "Control-c", modifiers: [] }),
      nativeInputKeyRecord("4", { modifiers: [] }),
      nativeInputKeyRecord("5", { eventType: "release" }),
      nativeInputKeyRecord("6", { baseLayoutKey: "d" }),
    ] as const;
    const admissions = records.map((record) => ({
      sequence: record.sequence,
      admissionId: `admission-${record.sequence}`,
      transaction: "1",
      sceneRevision: "1",
      rootEpoch: "1",
    }));

    await routeNativeInputRecords(
      {
        routeBridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: true,
        suppressNativeResize: undefined,
        setPending: () => undefined,
      },
      records,
      admissions,
    );

    expect(keys).toEqual(["a", "a"]);
  });

  it("attaches production host reads to native input admission", async () => {
    const session = new FakeNativeSession();
    let ingress: NodeTerminalNativeInputIngress | null = null;
    const ingressEvents: string[] = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      inputIngressHost: {
        attachNativeInputIngress: (next: NodeTerminalNativeInputIngress): (() => void) => {
          ingress = next;
          ingressEvents.push("attach");
          return (): void => {
            ingressEvents.push("remove");
            ingress = null;
          };
        },
        stopNativeInputAdmissions: (): Promise<void> => {
          ingressEvents.push("stop");
          return Promise.resolve();
        },
      },
    });

    await bridge.start();
    const activeIngress = requireNativeIngress(ingress);
    const bytes = Uint8Array.of(0x1b, 0x5b, 0x41);
    await activeIngress.feedInput(bytes);
    await activeIngress.resize(100, 30);
    expect(session.fedInput).toEqual([bytes]);
    expect(session.resizes).toContainEqual([100, 30]);
    await bridge.dispose();
    expect(ingress).toBe(null);
    expect(ingressEvents).toEqual(["attach", "stop", "remove"]);
  });

  it("rejects idle and flush operations after a native commit failure", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    session.throwOnCommit = true;
    listener.current?.();
    await expect(bridge.whenIdle()).rejects.toThrow("native commit failed");
    await expect(bridge.flush()).rejects.toThrow("native commit failed");
  });

  it("closes the public app when native startup fails", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    session.throwOnCommit = true;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");

    const attached = attachNativeFacade(fixture.app, bridge);
    await expect(attached.start()).rejects.toThrow("native commit failed");
    expect(fixture.disposeCalls()).toBe(1);
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);
    await expect(attached.close()).resolves.toMatchObject({ outcome: "closed" });
    await expect(attached.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("fails and closes a blocked public run after a background native failure", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const runStarted = Promise.withResolvers<void>();
    const fixture = appFixture("blocking", () => runStarted.resolve());
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    const running = attached.run();
    await runStarted.promise;
    session.throwOnCommit = true;
    listener.current?.();

    await expect(withTimeout(running)).rejects.toThrow("native commit failed");
    expect(fixture.disposeCalls()).toBe(1);
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);

    await expect(attached.dispose()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("surfaces native teardown failures instead of reporting disposal success", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    session.disposeError = new Error("native disposal failed");
    await expect(bridge.dispose()).rejects.toThrow("native disposal failed");
    expect(bridge.disposed).toBe(true);

    session.disposeError = null;
    await expect(bridge.dispose()).resolves.toBeUndefined();
    expect(session.isDisposed()).toBe(true);
  });

  it("preserves an irreversible output failure across repeated close", async () => {
    const session = new FakeNativeSession();
    const outputFailure = new Error("native output failed");
    let outputSequence = 0;
    let writeOutput = (bytes: Uint8Array): NodeHostWriteReceipt => {
      outputSequence += 1;
      return nativeOutputReceipt(bytes, outputSequence);
    };
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes): NodeHostWriteReceipt => writeOutput(bytes),
    });
    const fixture = appFixture("closed");
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    writeOutput = () => {
      throw outputFailure;
    };
    session.output.push(Uint8Array.of(1));
    await expect(bridge.flush()).rejects.toThrow("native output failed");

    writeOutput = (bytes): NodeHostWriteReceipt => {
      outputSequence += 1;
      return nativeOutputReceipt(bytes, outputSequence);
    };
    const first = await attached.close();
    expect(first.outcome).toBe("failed");
    expect(first.issues).toContainEqual(
      expect.objectContaining({
        error: outputFailure,
        outcome: "failed",
        stage: "session",
      }),
    );
    const second = await attached.close();
    expect(second.outcome).toBe("failed");
    expect(second.issues).toContainEqual(
      expect.objectContaining({
        error: outputFailure,
        outcome: "failed",
        stage: "session",
      }),
    );
    expect(session.isDisposed()).toBe(true);
  });

  it("returns a typed run receipt when final native cleanup fails", async () => {
    const session = new FakeNativeSession();
    const disposalFailure = new Error("native disposal failed");
    session.disposeError = disposalFailure;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");
    const attached = attachNativeFacade(fixture.app, bridge);

    const receipt = await attached.run();

    expect(receipt.close.outcome).toBe("failed");
    expect(receipt.close.issues).toContainEqual(
      expect.objectContaining({
        error: disposalFailure,
        outcome: "failed",
        stage: "session",
      }),
    );
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);
  });

  it("returns a failed close report after native disposal completes with an error", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");
    const disposalFailure = new Error("native disposal failed");
    const attached = attachNativeFacade(fixture.app, bridge);

    await bridge.start();
    session.disposeError = disposalFailure;

    const report = await attached.close();

    expect(report.outcome).toBe("failed");
    expect(report.issues).toEqual([
      expect.objectContaining({
        error: disposalFailure,
        outcome: "failed",
        stage: "session",
      }),
    ]);
    expect(report.steps).toContainEqual({ stage: "session", outcome: "failed" });
    expect(fixture.state()).toBe("closed");
  });

  it("retains a failed source unsubscribe for a later disposal retry", async () => {
    const listener = { current: null as (() => void) | null };
    const unsubscribeFailure = new Error("source unsubscribe failed");
    let unsubscribeAttempts = 0;
    const unsubscribeActions: Array<() => void> = [
      () => {
        throw unsubscribeFailure;
      },
      () => {
        throw unsubscribeFailure;
      },
      () => {
        listener.current = null;
      },
    ];
    const source: FrameSource<null> = {
      getSnapshot: () => null,
      subscribe: (next) => {
        listener.current = next;
        return () => {
          unsubscribeAttempts += 1;
          unsubscribeActions.shift()?.();
        };
      },
      render: () => element,
      dispose: () => undefined,
    };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    const firstFailure = await bridge.dispose().then(
      () => null,
      (error: unknown) => error,
    );
    expect(requireAggregateError(firstFailure).errors).toContain(unsubscribeFailure);
    expect(listener.current).not.toBeNull();

    await expect(bridge.dispose()).resolves.toBeUndefined();
    expect(listener.current).toBeNull();
    expect(unsubscribeAttempts).toBe(3);
  });

  it("joins native teardown before starting public cleanup", async () => {
    const order: string[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");
    const app: SytuiApp<null> = {
      ...fixture.app,
      close: async () => {
        order.push("app");
        return fixture.app.close();
      },
      dispose: async () => {
        order.push("app");
        return fixture.app.dispose();
      },
    };
    const originalDispose = bridge.dispose.bind(bridge);
    const dispose = vi.spyOn(bridge, "dispose").mockImplementation(async () => {
      order.push("bridge");
      await originalDispose();
    });

    await attachNativeFacade(app, bridge).close();

    expect(order).toEqual(["bridge", "app"]);
    dispose.mockRestore();
  });

  it("keeps the public host active while native disposal drains output", async () => {
    const session = new FakeNativeSession();
    const fixture = appFixture("closed");
    const outputStates: SytuiAppSnapshot["state"][] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, _watermark): NodeHostWriteReceipt => {
        outputStates.push(fixture.state());
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    outputStates.length = 0;
    session.output.push(Uint8Array.of(0x5a));

    await attached.close();

    expect(outputStates).toEqual(["active"]);
    expect(fixture.state()).toBe("closed");
  });

  it("publishes a root only after the wrapped render commits", () => {
    const first = element;
    const second: UIElement = Object.freeze({ ...element, key: "second" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.5" },
      frameId: "1",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const renderFailure = new Error("render failed");
    let activeRenderRoot: SytuiRenderRoot = () => {
      return { frame };
    };
    const renderRoot: SytuiRenderRoot = (root, context) => activeRenderRoot(root, context);
    const tracked = trackNativeRoot(renderRoot);

    const firstOutput = tracked.renderRoot(first, renderContext);
    expect(tracked.rootProvider()).toBe(null);
    firstOutput.onCommit?.();
    expect(tracked.rootProvider()).toBe(first);

    activeRenderRoot = () => {
      throw renderFailure;
    };
    expect(() => tracked.renderRoot(second, renderContext)).toThrow("render failed");
    expect(tracked.rootProvider()).toBe(first);
  });

  it("cancels prepared correlations before a retry and does not restage on commit", () => {
    const first = element;
    const second: UIElement = Object.freeze({ ...element, key: "retry" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.5" },
      frameId: "retry-frame",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const commits: Array<{ readonly phase: string; readonly epoch: bigint }> = [];
    tracked.subscribe((commit) => {
      commits.push({ phase: commit.phase, epoch: commit.epoch });
    });

    const firstOutput = tracked.renderRoot(first, renderContext);
    firstOutput.onPrepare?.();
    firstOutput.onPrepare?.();
    firstOutput.onAbort?.();
    firstOutput.onAbort?.();
    const retryOutput = tracked.renderRoot(second, renderContext);
    retryOutput.onPrepare?.();
    retryOutput.onCommit?.();

    expect(commits).toEqual([
      { phase: "prepared", epoch: 1n },
      { phase: "aborted", epoch: 1n },
      { phase: "prepared", epoch: 2n },
      { phase: "committed", epoch: 2n },
    ]);
    expect(tracked.rootProvider()).toBe(second);
  });

  it("stages a prepared root once and cancels it when publication aborts", async () => {
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.5" },
      frameId: "bridge-frame",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const staged: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const canceled: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      onNativeRootPrepared: (correlation) => staged.push(correlation),
      onNativeRootAborted: (correlation) => canceled.push(correlation),
    });
    const output = tracked.renderRoot(element, renderContext);

    output.onPrepare?.();
    output.onCommit?.();
    expect(staged).toEqual([{ frame: "bridge-frame", rootEpoch: "1" }]);
    expect(canceled).toEqual([]);

    const abortedOutput = tracked.renderRoot(element, renderContext);
    abortedOutput.onPrepare?.();
    abortedOutput.onAbort?.();
    expect(staged).toEqual([
      { frame: "bridge-frame", rootEpoch: "1" },
      { frame: "bridge-frame", rootEpoch: "2" },
    ]);
    expect(canceled).toEqual([{ frame: "bridge-frame", rootEpoch: "2" }]);
    await bridge.dispose();
  });

  it("unwinds the wrapped preparation when native staging fails", () => {
    const preparationFailure = new Error("native staging failed");
    let prepareCalls = 0;
    let abortCalls = 0;
    const phases: string[] = [];
    const tracked = trackNativeRoot(() => ({
      frame: nativeFrame("prepare-failure"),
      onPrepare: () => {
        prepareCalls += 1;
      },
      onAbort: () => {
        abortCalls += 1;
      },
    }));
    tracked.subscribe((commit) => {
      phases.push(commit.phase);
      throwForCommitPhase(commit.phase, "prepared", preparationFailure);
    });
    const output = tracked.renderRoot(element, renderContext);

    expect(() => output.onPrepare?.()).toThrow(preparationFailure);
    output.onAbort?.();
    expect(prepareCalls).toBe(1);
    expect(abortCalls).toBe(1);
    expect(phases).toEqual(["prepared", "aborted"]);
  });

  it("does not abort a published root when a commit listener fails", () => {
    const commitFailure = new Error("native commit observer failed");
    let abortCalls = 0;
    let commitCalls = 0;
    const root = Object.freeze({ ...element, key: "committed" });
    const tracked = trackNativeRoot(() => ({
      frame: nativeFrame("commit-failure"),
      onAbort: () => {
        abortCalls += 1;
      },
      onCommit: () => {
        commitCalls += 1;
      },
    }));
    tracked.subscribe((commit) => {
      throwForCommitPhase(commit.phase, "committed", commitFailure);
    });
    const output = tracked.renderRoot(root, renderContext);

    output.onPrepare?.();
    expect(() => output.onCommit?.()).toThrow(commitFailure);
    output.onAbort?.();
    expect(commitCalls).toBe(1);
    expect(abortCalls).toBe(0);
    expect(tracked.rootProvider()).toBe(root);
  });

  it("restores the last committed root and discards output from an admitted abort", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) => ({
      artifacts,
      frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
    }));
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new AbortAfterNativeAdmissionSession();
    const writes: Uint8Array[] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    session.onAdmission = () => {
      session.onAdmission = null;
      secondOutput.onAbort?.();
    };
    secondOutput.onPrepare?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(writes).toEqual([Uint8Array.of(1), Uint8Array.of(3)]);
    expect(tracked.rootProvider()).toBe(first);
    await bridge.dispose();
  });

  it("keeps NodeTerminalHost native receipts contiguous across an admitted abort", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) => ({
      artifacts,
      frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
    }));
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new AbortAfterNativeAdmissionSession();
    const fixture = createNativeOutputHost();
    fixture.host.enableNativeOutputAuthority();
    await fixture.host.open();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      nativeOutputAuthority: true,
      onOutput: async (bytes, watermark): Promise<NodeHostWriteReceipt> => {
        const receipt = await fixture.host.writeNativeOutput(bytes, watermark);
        fixture.receipts.push(receipt.session.targetFrameId);
        return receipt;
      },
      onNativeRootPrepared: fixture.host.stageNativeOutputCorrelation,
      onNativeRootAborted: fixture.host.cancelNativeOutputCorrelation,
      onNativeOutputReady: fixture.host.markNativeOutputReady,
      onNativeOutputCorrelation: fixture.host.bindNativeOutputCorrelation,
      onNativeOutputComplete: fixture.host.acknowledgeNativeOutput,
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    session.onAdmission = () => {
      session.onAdmission = null;
      secondOutput.onAbort?.();
    };
    secondOutput.onPrepare?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(fixture.receipts).toEqual(["native-1", "native-2"]);
    expect(fixture.writes).toEqual([1, 3]);
    expect(tracked.rootProvider()).toBe(first);
    await bridge.dispose();
    await fixture.host.close();
  });

  it("skips a prepared root aborted before reconciliation", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) => ({
      artifacts,
      frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
    }));
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new FramedFakeNativeSession();
    const writes: Uint8Array[] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    secondOutput.onPrepare?.();
    secondOutput.onAbort?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(2);
    expect(writes).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);
    expect(tracked.rootProvider()).toBe(first);
    await bridge.dispose();
  });

  it("cancels a retained prepared correlation during disposal", async () => {
    const tracked = trackNativeRoot(() => ({ frame: nativeFrame("dispose-frame") }));
    const canceled: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      onNativeRootAborted: (correlation) => canceled.push(correlation),
    });
    const output = tracked.renderRoot(element, renderContext);
    output.onPrepare?.();

    await bridge.dispose();

    expect(canceled).toEqual([{ frame: "dispose-frame", rootEpoch: "1" }]);
  });
});
