import { NativeSelectionPaintTicket } from "../src/selection-paint.ts";
import { NativeFacadeRuntime } from "../src/native-facade-construction.ts";
import { NativeFacadeCapabilities } from "../src/native-facade-capabilities.ts";
import { NativeFacadeOperations } from "../src/native-facade-operations.ts";
import { nativeFacadeDisposalStatus } from "../src/native-facade-disposal.ts";
import {
  handleNativeFacadeCommitAcknowledged,
  type NativeFacadePendingCommit,
} from "../src/native-facade-commit.ts";
import { createNativeFacadeCommitAdmissionHandler } from "../src/native-facade-admission.ts";
import { nativeEvidence } from "../src/native-input-boundary.ts";
import { createComponentReconciler } from "@sytui/jsx";
import { requestTerminalPresentationRender } from "@sytui/host-node/_private/render-publication";
import { resource } from "../../sytui-host-node/test/app-fixture.ts";
import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import { TextSelectionController } from "@sytui/controllers";
import { describe, expect, it } from "vitest";
import { Text } from "@sytui/ui";
import {
  createFacadeInteractionHost,
  createTerminalApp,
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  type NativeTextSelection,
  type NativeCommitContext,
  type NativeCommitEvidence,
  type NativeFrameSnapshot,
} from "@sytui/host-node";
import { createApp, createAppSource, type SytuiApp } from "../src/index.ts";
import { createNativeFacadeBridge } from "../src/native-facade.ts";
import { TestInput, TestOutput, appOptions } from "./public-facade-fixtures.tsx";
import {
  FramedFakeNativeSession,
  sourceFixture,
  createNativeOutputHost,
  nativeInteractionArtifacts,
  element,
} from "./native-facade-fixtures.ts";

function applicationSelection<State>(app: SytuiApp<State>): TextSelectionController {
  const selection = app.textSelection;
  if (selection === undefined) throw new Error("application selection controller is unavailable");
  return selection;
}

async function pointer<State>(
  app: SytuiApp<State>,
  action: "press" | "move" | "release",
  column: number,
): Promise<void> {
  const result = await app.interaction.dispatchAsync({
    type: "mouse",
    action,
    button: "primary",
    column,
    row: 0,
    modifiers: [],
    delta: 0,
    routeGeneration: app.capabilities.snapshot.routeGeneration,
  });
  expect(result.ok).toBe(true);
  await app.whenIdle();
}

describe("ordinary application selection presentation", () => {
  it("keeps native content selection across idle without a semantic source publication", async () => {
    let renders = 0;
    const source = createAppSource({
      initialState: { text: "CopyProbe" },
      render: (state) => {
        renders += 1;
        return Text({ text: state.text, selectable: true });
      },
    });
    const app = createApp({ ...appOptions(new TestInput(), new TestOutput()), source });
    try {
      await app.start();
      const selection = applicationSelection(app);
      const before = renders;
      const revision = app.interaction.artifacts?.sceneRevision;
      await pointer(app, "press", 0);
      expect(selection.snapshot.dragging).toBe(true);
      await pointer(app, "move", 8);
      expect(selection.copy()).toBe("CopyProbe");
      expect(selection.snapshot.dragging).toBe(true);
      await pointer(app, "release", 8);
      expect(selection.snapshot.dragging).toBe(false);
      expect(selection.copy()).toBe("CopyProbe");
      expect(renders).toBe(before);
      expect(app.interaction.artifacts?.sceneRevision).toBe(revision);
      expect(
        selection.frame?.spans
          .filter((span) => span.rendererSelected)
          .map((span) => span.text)
          .join(""),
      ).toBe("CopyProbe");
      expect(selection.frame?.cells?.filter((cell) => cell.rendererSelected)).toHaveLength(9);
      expect(app.lastError).toBeNull();
    } finally {
      await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
      expect(app.lastError).toBeNull();
    }
  });

  it("does not preserve a drag across an actual same-looking source update", async () => {
    const source = createAppSource({
      initialState: { text: "CopyProbe", version: 0 },
      render: (state) => Text({ text: state.text, selectable: true }),
    });
    const app = createApp({ ...appOptions(new TestInput(), new TestOutput()), source });
    try {
      await app.start();
      const selection = applicationSelection(app);
      await pointer(app, "press", 0);
      expect(selection.snapshot.dragging).toBe(true);
      const revision = app.interaction.artifacts?.sceneRevision;
      source.setState({ text: "CopyProbe", version: 1 });
      await app.whenIdle();
      expect(app.interaction.artifacts?.sceneRevision).not.toBe(revision);
      expect(selection.snapshot.dragging).toBe(false);
      expect(app.lastError).toBeNull();
    } finally {
      await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
      expect(app.lastError).toBeNull();
    }
  });
});

describe("native-owned initial presentation availability", () => {
  it("does not turn normal startup frame installation into an unavailable paint request", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const controller = new TextSelectionController();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
      textSelection: controller,
    });
    let installations = 0;
    const unsubscribe = controller.subscribe(() => {
      installations += 1;
    });
    try {
      await app.start();
      const committed = session.commits.length;
      expect(committed).toBeGreaterThan(0);
      expect(installations).toBeGreaterThan(0);
      await app.whenIdle();
      expect(app.lastError).toBeNull();
      expect(session.commits).toHaveLength(committed);
      expect(controller.snapshot.selection).toBeNull();
    } finally {
      unsubscribe();
      try {
        await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
        expect(app.lastError).toBeNull();
        expect(session.disposeCalls()).toBe(0);
      } finally {
        session.dispose();
        controller.dispose();
      }
    }
  });

  it("keeps startup/no-op decisions separate from an unavailable real range change", async () => {
    const session = new FramedFakeNativeSession();
    let factories = 0;
    let selection: NativeTextSelection | undefined;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 20, rows: 4 },
      nativeOutputOwnership: "native",
      sessionOwnership: "caller",
      sessionFactory: () => {
        factories += 1;
        return session;
      },
      selection: () => selection,
    });
    const event = { type: "key" as const, key: "ArrowRight", modifiers: [], routeGeneration: "1" };
    try {
      bridge.requestSelectionPaint({ event, handled: true, changed: false });
      expect(bridge.lastError).toBeNull();
      expect(factories).toBe(0);
      expect(session.commits).toEqual([]);
      selection = { anchor: { row: 0, column: 0 }, extent: { row: 0, column: 1 } };
      bridge.requestSelectionPaint({ event: { ...event }, handled: true, changed: true });
      expect(bridge.lastError).toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
      expect(factories).toBe(0);
      expect(session.commits).toEqual([]);
      await expect(bridge.whenIdle()).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
    } finally {
      await bridge.dispose();
      session.dispose();
    }
  });
});

const NO_DISPOSAL_OBSERVER = (): void => undefined;

class ZeroOutputPaintSession extends FramedFakeNativeSession {
  observeDispose: () => void = NO_DISPOSAL_OBSERVER;
  override dispose(): void {
    this.observeDispose();
    super.dispose();
  }
  constructor() {
    super(true);
  }
  override commitWithContext(
    bytes: Uint8Array,
    context: NativeCommitContext,
  ): ReturnType<FramedFakeNativeSession["commitWithContext"]> {
    const acknowledgement = super.commitWithContext(bytes, context);
    // Model a worker's zero-byte applied result, not native renderer behavior.
    let record = this.peekOutputWithProvenance();
    while (record !== null) {
      this.drainOutputWithProvenance(record.total);
      record = this.peekOutputWithProvenance();
    }
    return acknowledgement;
  }
}

function modelSelectionFrame(transaction: string): NativeFrameSnapshot {
  return {
    frameHash: transaction,
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: 80,
    rows: 24,
    cursor: null,
    spans: [
      {
        id: "1",
        row: 0,
        column: 0,
        width: 1,
        text: "a",
        styleId: "0",
        sourceNode: null,
        sourceStart: null,
        sourceEnd: null,
        selectable: true,
        selected: false,
        rendererSelected: false,
      },
    ],
    cells: Array.from({ length: 80 * 24 }, (_value, index) =>
      index === 0
        ? {
            kind: "head" as const,
            spanId: "1",
            headOffset: null,
            styleId: "0",
            selectable: true,
            selected: false,
            rendererSelected: false,
          }
        : {
            kind: "empty" as const,
            spanId: null,
            headOffset: null,
            styleId: "0",
            selectable: false,
            selected: false,
            rendererSelected: false,
          },
    ),
  };
}

function observeSettlement<Value>(
  promise: Promise<Value>,
  settled: () => void,
): Promise<PromiseSettledResult<Value>> {
  return promise.then(
    (value) => {
      settled();
      return { status: "fulfilled", value };
    },
    (reason: unknown) => {
      settled();
      return { status: "rejected", reason };
    },
  );
}

function includesFailure(value: unknown, expected: Error, seen = new Set<unknown>()): boolean {
  if (value === expected) return true;
  if (seen.has(value)) return false;
  seen.add(value);
  if (
    value instanceof AggregateError &&
    value.errors.some((error: unknown) => includesFailure(error, expected, seen))
  )
    return true;
  return value instanceof Error && includesFailure(value.cause, expected, seen);
}

function paintLeaseBlocked(interaction: ReturnType<typeof createFacadeInteractionHost>): boolean {
  const acquired = interaction.acquirePublicationLease();
  if (!acquired.ok) return true;
  const released = interaction.releasePublicationLease(acquired.value);
  if (!released.ok) throw new Error(released.error.remedy);
  return false;
}

async function paintFailureModel(publication?: "reenter" | "unchanged") {
  const host = createNativeOutputHost();
  const interaction = createFacadeInteractionHost({}, { columns: 80, rows: 24 });
  const semantic = nativeInteractionArtifacts();
  const artifacts = {
    ...semantic,
    bindings: [],
    commandTargets: [],
    targets: [],
    parents: [],
    hitRegions: [],
    focusOrder: [],
    focusScopes: [{ id: "root", nodeIds: [] }],
  };
  const replaced = interaction.replaceArtifacts(artifacts);
  if (!replaced.ok) throw new Error(replaced.error.remedy);
  const context: NativeCommitContext = {
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    frame: "1",
    columns: 80,
    rows: 24,
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    targetBindings: [],
  };
  const session = new ZeroOutputPaintSession();
  session.nativeFrameFactory = modelSelectionFrame;
  const component = createComponentReconciler();
  session.commitWithContext(component.reconcile(element).encoded, context);
  session.drainEvents(64);
  const baselineApplied = session.lastAppliedCommit();
  if (
    baselineApplied === null ||
    baselineApplied.geometry === undefined ||
    baselineApplied.nativeFrame === undefined
  )
    throw new Error("model baseline did not apply a complete frame");
  const baseline: NativeCommitEvidence = {
    acknowledged: true,
    transaction: baselineApplied.transaction,
    sessionGeneration: context.sessionGeneration,
    sceneRevision: context.sceneRevision,
    rootEpoch: context.rootEpoch,
    viewport: { columns: 80, rows: 24 },
    geometry: baselineApplied.geometry,
    nativeFrame: baselineApplied.nativeFrame,
  };
  const routeBridge = new NativeInteractionRouteBridge({
    interaction,
    sessionGeneration: "1",
    routeGeneration: "1",
  });
  const initial = routeBridge.publish(
    nativeEvidence(baseline, artifacts, baselineApplied.geometry, []),
  );
  if (!initial.ok) throw new Error(initial.error.remedy);
  const trace: string[] = [];
  const outputWaiting = Promise.withResolvers<void>();
  const retirementWaiting = Promise.withResolvers<void>();
  const retirementStarted = Promise.withResolvers<void>();
  const retirementHold = Promise.withResolvers<void>();
  void retirementHold.promise.catch(() => undefined);
  const primary = new Error("paint operation failed");
  const cleanup = new Error("fake worker retirement failed");
  session.disposeError = publication === undefined ? cleanup : null;
  let retirement: Promise<void> | null = null;
  let ticket: NativeSelectionPaintTicket | null = null;
  let armed = false;
  let ackSettled = false,
    jobSettled = false,
    hostSettled = false;
  let published = 0,
    outputCalls = 0;
  const disposalSnapshots: Readonly<{
    ackSettled: boolean;
    jobSettled: boolean;
    hostSettled: boolean;
  }>[] = [];
  session.observeDispose = () => {
    trace.push("native-dispose-entered");
    disposalSnapshots.push({ ackSettled, jobSettled, hostSettled });
    retirementWaiting.resolve();
  };
  const app = createTerminalApp({
    host: host.host,
    interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    beforeHostClose: () => retirement ?? Promise.resolve(),
    render: () => ({
      nativeOnly: true as const,
      nativeFrameId: "1",
      reuseArtifacts: true as const,
      onPrepare: () => host.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" }),
    }),
  });
  const owner = {};
  const source = createAppSource({ initialState: { version: 0 }, render: () => element });
  const originalSource = source.getSnapshot();
  const controller = new TextSelectionController();
  controller.setFrame(baselineApplied.nativeFrame);
  const runtime = new NativeFacadeRuntime({
    source,
    selectionFrame: (frame, paint) => {
      if (paint === undefined) controller.setFrame(frame);
      else paint.admitFrame(frame, controller);
    },
    interaction,
    viewport: { columns: 80, rows: 24 },
    nativeOutputAuthority: true,
    nativeOutputOwnership: "host",
    sessionOwnership: "app",
    selectionPaintHost: { app, host: host.host, interaction },
    onOutput: () => {
      outputCalls += 1;
      throw new Error("zero-output model unexpectedly wrote bytes");
    },
    onNativeOutputComplete: (watermark) => {
      trace.push("ack-output-wait");
      outputWaiting.resolve();
      if (publication !== undefined) host.host.acknowledgeNativeOutput(watermark);
    },
    onError: (error) => host.host.rejectNativeOutputAuthority(error),
  });
  const capabilities = new NativeFacadeCapabilities(runtime, owner);
  const operations = new NativeFacadeOperations(runtime, capabilities, owner);
  capabilities.establishSessionLease(session);
  runtime.started = true;
  runtime.nativeRouteBridge = routeBridge;
  const admitted = createNativeFacadeCommitAdmissionHandler({
    abortedRootEpochs: runtime.abortedRootEpochs,
    nativeRecoveryTransactions: runtime.nativeRecovery,
    pendingCommitQueue: runtime.pendingCommitQueue,
    pendingCommits: runtime.pendingCommits,
  });
  const orchestrator = new NativeOrchestrator({
    session,
    sessionOwnership: "caller",
    source: runtime.sourceBoundary,
    maxPending: 1,
    reconciler: {
      reconcile: () => {
        if (!armed || ticket === null) return null;
        armed = false;
        const result = component.reconcile(element);
        const pending: NativeFacadePendingCommit = {
          bytes: result.encoded,
          context: ticket.context,
          artifacts,
          selectionPaint: ticket,
        };
        runtime.pendingCommitQueue.push(pending);
        return {
          submission: { bytes: result.encoded, context: ticket.context },
          motionIntents: [],
        };
      },
      dispose: () => {
        component.dispose();
      },
    },
    onCommitAdmitted: admitted,
    onCommitAcknowledged: async (acknowledgement, _reason, applied, kind, submission) => {
      trace.push("ack-entered");
      try {
        await handleNativeFacadeCommitAcknowledged({
          acknowledgement,
          applied,
          kind,
          submission,
          abortedRootEpochs: runtime.abortedRootEpochs,
          pendingCommits: runtime.pendingCommits,
          output: runtime.output,
          onNativeOutputCorrelation: undefined,
          disposed: () => runtime.disposed,
          failure: () => runtime.failure,
          currentArtifacts: () => interaction.artifacts,
          deferPublicationUntilCommit: false,
          interaction,
          onPublished: (commit) => {
            published += 1;
            if (publication !== undefined) capabilities.setLastNativeCommit(commit);
          },
          pendingPublications: runtime.pendingNativePublications,
          routeBridge,
          nativeRecoveryTransactions: runtime.nativeRecovery,
          recoverableOutputFailure: () => null,
          clearRecoverableOutputFailure: () => undefined,
        });
      } finally {
        ackSettled = true;
        trace.push("ack-unwound");
      }
    },

    onError: (error) => runtime.recordError(error),
  });
  runtime.orchestrator = orchestrator;
  host.host.enableNativeOutputAuthority();
  host.host.attachNativeOutputAuthority(() => {
    host.host.markNativeOutputReady();
    host.host.acknowledgeNativeOutput({ transaction: "1", frame: "1", rootEpoch: "1" });
  });
  try {
    await app.start();
  } catch (cause: unknown) {
    const cleanupResults = await Promise.allSettled([runtime.disposeNow(), app.close()]);
    throw new AggregateError(
      [
        cause,
        ...cleanupResults.flatMap((result) =>
          result.status === "rejected" ? [result.reason as unknown] : [],
        ),
      ],
      "paint lifecycle model setup failed",
      { cause },
    );
  }
  ticket = new NativeSelectionPaintTicket(
    context,
    undefined,
    baseline,
    { app, host: host.host, interaction },
    () => {
      if (runtime.failure !== null || runtime.disposed)
        throw new Error("model native authority retired");
      if (source.getSnapshot() !== originalSource) throw primary;
    },
    "1",
    session,
    (cause) => {
      runtime.recordError(cause);
      retirement = runtime.disposeNow().then(
        () => {
          trace.push("native-retired");
          return undefined;
        },
        (error: unknown) => {
          trace.push("native-retired");
          throw error;
        },
      );
      retirementStarted.resolve();
      return retirement;
    },
  );
  const unsubscribe = controller.subscribe(() => {
    trace.push("frame-subscriber");
    if (publication === "reenter") {
      runtime.rootCommitTail = retirementHold.promise;
      source.setState({ version: 1 });
    }
  });
  const active = ticket;
  const job = observeSettlement(active.completion, () => {
    jobSettled = true;
    trace.push("job-settled");
  });
  const start = (beforeSubmission: boolean): Promise<PromiseSettledResult<unknown>> =>
    observeSettlement(
      requestTerminalPresentationRender(app, {
        output: {
          nativeOnly: true as const,
          nativeFrameId: "1",
          reuseArtifacts: true as const,
          onPrepare: () => host.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" }),
          onAbort: () => active.fail(primary),
        },
        prepare: (attempt, lease, signal) => active.prepare(attempt, lease, signal),
        deliver: (transaction) =>
          active.deliver(transaction, () => {
            if (beforeSubmission) throw primary;
            armed = true;
            runtime.notifySourceCommit?.("selection-paint");
          }),
      }),
      () => {
        hostSettled = true;
        trace.push("host-settled");
      },
    );
  const close = (): Promise<PromiseSettledResult<unknown>> =>
    observeSettlement(app.close(), () => undefined);
  return {
    primary,
    cleanup,
    host,
    app,
    session,
    runtime,
    owner,
    interaction,
    controller,
    operations,
    trace,
    job,
    start,
    close,
    dispose: () => runtime.disposeNow(),
    active,
    outputWaiting: outputWaiting.promise,
    retirementWaiting: retirementWaiting.promise,
    retirementStarted: retirementStarted.promise,
    rejectRetirement: () => retirementHold.reject(cleanup),
    disposalSnapshots,
    state: () => ({
      ackSettled,
      jobSettled,
      hostSettled,
      published,
      outputCalls,
      sourceVersion: source.getSnapshot().version,
    }),
    settle: async () => {
      unsubscribe();
      retirementHold.resolve();
      if (publication === "unchanged") await runtime.disposeNow();
      else active.fail(primary);
      await job;
      await close();
    },
  };
}

describe("paint failure JS lifecycle model", () => {
  it("holds the host lease through failed retirement after a frame subscriber changes source", async () => {
    const model = await paintFailureModel("reenter");
    const host = model.start(false);
    try {
      await model.retirementStarted;
      expect((await model.job).status).toBe("fulfilled");
      expect(model.state()).toMatchObject({
        ackSettled: true,
        jobSettled: true,
        hostSettled: false,
        published: 1,
        sourceVersion: 1,
      });
      expect(model.trace.indexOf("frame-subscriber")).toBeLessThan(
        model.trace.indexOf("job-settled"),
      );
      expect(model.session.lastAppliedCommit()?.transaction).toBe("2");
      expect(paintLeaseBlocked(model.interaction)).toBe(true);
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("pending");
      expect(model.session.isDisposed()).toBe(false);
      model.rejectRetirement();
      const rendered = await host;
      expect(rendered.status).toBe("rejected");
      expect(includesFailure(rejectionOf(rendered), model.primary)).toBe(true);
      expect(includesFailure(rejectionOf(rendered), model.cleanup)).toBe(true);
      expect(model.trace.indexOf("native-retired")).toBeLessThan(
        model.trace.indexOf("host-settled"),
      );
      expect(model.disposalSnapshots).toEqual([
        { ackSettled: true, jobSettled: true, hostSettled: false },
      ]);
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("failed");
      expect(model.session.isDisposed()).toBe(true);
      const closing = await model.close();
      expect(closing.status).toBe("rejected");
      expect(includesFailure(rejectionOf(closing), model.cleanup)).toBe(true);
      expect(model.host.writes).toEqual([]);
    } finally {
      await model.settle();
      await host;
    }
  });

  it("completes the same frame publication when its subscriber leaves source custody unchanged", async () => {
    const model = await paintFailureModel("unchanged");
    const beforeFrame = model.controller.frame;
    const host = model.start(false);
    try {
      expect((await model.job).status).toBe("fulfilled");
      expect((await host).status).toBe("fulfilled");
      expect(model.trace).toContain("frame-subscriber");
      expect(model.trace).not.toContain("native-dispose-entered");
      expect(model.runtime.lastNativeCommit?.nativeFrame?.frameHash).toBe("2");
      expect(model.controller.frame).not.toBe(beforeFrame);
      expect(model.controller.frame).toMatchObject({
        unicodeProfile: "sytui-unicode-17-narrow-v1",
        columns: 80,
        rows: 24,
        spans: [{ id: "1", row: 0, column: 0, width: 1, text: "a", selectable: true }],
      });
      expect(model.controller.frame?.cells?.[0]).toMatchObject({
        kind: "head",
        spanId: "1",
        selectable: true,
      });
      expect(model.session.lastAppliedCommit()?.transaction).toBe("2");
      expect(model.runtime.lastError).toBeNull();
      expect(model.host.writes).toEqual([]);
      expect(model.state()).toMatchObject({
        ackSettled: true,
        published: 1,
        outputCalls: 0,
        sourceVersion: 0,
      });
      await model.dispose();
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("complete");
      expect(await model.close()).toMatchObject({
        status: "fulfilled",
        value: { outcome: "closed", issues: [] },
      });
      expect(model.runtime.lastError).toBeNull();
    } finally {
      await model.settle();
      await host;
    }
  });

  it("observes real retirement before settling a producer failure that submitted no paint", async () => {
    const model = await paintFailureModel();
    const host = model.start(true);
    try {
      await model.retirementWaiting;
      expect(model.session.commits).toHaveLength(1);
      expect(model.disposalSnapshots).toEqual([
        { ackSettled: false, jobSettled: false, hostSettled: false },
      ]);
      const [job, rendered] = await Promise.all([model.job, host]);
      expect(job.status).toBe("rejected");
      expect(rendered.status).toBe("rejected");
      expect(includesFailure(rejectionOf(rendered), model.primary)).toBe(true);
      expect(includesFailure(rejectionOf(job), model.cleanup)).toBe(true);
      expect(model.trace.indexOf("native-retired")).toBeLessThan(
        model.trace.indexOf("job-settled"),
      );
      expect(model.trace.indexOf("job-settled")).toBeLessThan(model.trace.indexOf("host-settled"));
      expect(model.runtime.lastError).not.toBeNull();
      expect(model.runtime.failure).toBe(model.primary);
      expect(model.session.isDisposed()).toBe(true);
      await expect(model.operations.whenIdle()).rejects.toBe(model.primary);
      const idle = await observeSettlement(model.app.whenIdle(), NO_DISPOSAL_OBSERVER);
      expect(idle.status).toBe("rejected");
      expect(includesFailure(rejectionOf(idle), model.primary)).toBe(true);
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("failed");
      const closing = await model.close();
      expect(closing.status).toBe("rejected");
      expect(includesFailure(rejectionOf(closing), model.cleanup)).toBe(true);
      expect(model.host.writes).toEqual([]);
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });

  it("cancels the owned barrier so the submitted ACK unwinds before disposal and job completion", async () => {
    const model = await paintFailureModel();
    const host = model.start(false);
    try {
      await model.outputWaiting;
      expect(model.session.commits).toHaveLength(2);
      expect(model.state()).toMatchObject({
        ackSettled: false,
        jobSettled: false,
        hostSettled: false,
      });
      model.host.host.rejectNativeOutputAuthority(model.primary);
      await model.retirementWaiting;
      expect(model.disposalSnapshots).toEqual([
        { ackSettled: true, jobSettled: false, hostSettled: false },
      ]);
      expect(model.trace.indexOf("ack-unwound")).toBeLessThan(
        model.trace.indexOf("native-dispose-entered"),
      );
      const [job, rendered] = await Promise.all([model.job, host]);
      expect(job.status).toBe("rejected");
      expect(rendered.status).toBe("rejected");
      expect(includesFailure(rejectionOf(rendered), model.primary)).toBe(true);
      expect(includesFailure(rejectionOf(job), model.cleanup)).toBe(true);
      expect(model.trace.indexOf("native-retired")).toBeLessThan(
        model.trace.indexOf("job-settled"),
      );
      expect(model.trace.indexOf("job-settled")).toBeLessThan(model.trace.indexOf("host-settled"));
      expect(model.runtime.lastError).not.toBeNull();
      expect(model.runtime.failure).toBe(model.primary);
      expect(model.session.isDisposed()).toBe(true);
      await expect(model.operations.whenIdle()).rejects.toBe(model.primary);
      const idle = await observeSettlement(model.app.whenIdle(), NO_DISPOSAL_OBSERVER);
      expect(idle.status).toBe("rejected");
      expect(includesFailure(rejectionOf(idle), model.primary)).toBe(true);
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("failed");
      const closing = await model.close();
      expect(closing.status).toBe("rejected");
      expect(includesFailure(rejectionOf(closing), model.cleanup)).toBe(true);
      expect(model.host.writes).toEqual([]);
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });
});

function rejectionOf(result: PromiseSettledResult<unknown>): unknown {
  if (result.status !== "rejected") throw new Error("expected failed lifecycle result");
  return result.reason;
}
