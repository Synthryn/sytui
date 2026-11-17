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
import { createHarness } from "./react/direct-helpers.ts";
import { requestTerminalPresentationRender } from "../src/host/render-publication-private.ts";
import { resource } from "./host/app-fixture.ts";
import { registerLoadedNativeSession } from "../src/host/native.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { describe, expect, it } from "vitest";
import { createElement, createElement as createReactElement } from "react";
import {
  createFacadeInteractionHost,
  createTerminalApp,
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  type NativeAppliedCommit,
  type NativeTextSelection,
  type NativeCommitContext,
  type NativeCommitEvidence,
  type NativeFrameSnapshot,
} from "../src/host/index.ts";
import { type SytuiApp } from "../src/index.ts";
import { createNativeFacadeBridge, trackNativeRoot } from "../src/native-facade.ts";
import type { NativeRootCommit } from "../src/native-root.ts";
import { TestInput, TestOutput, appOptions } from "./public-facade-fixtures.ts";
import {
  FramedFakeNativeSession,
  directSource,
  renderContext,
  createNativeOutputHost,
  nativeInteractionArtifacts,
  element,
} from "./native-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/host-source.ts";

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
    const source = createTestFrameSource({
      initialState: { text: "CopyProbe" },
      render: (state) => {
        renders += 1;
        return createElement("text", { selectable: true }, state.text);
      },
    });
    const app = createSourceApp({ ...appOptions(new TestInput(), new TestOutput()), source });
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
    const source = createTestFrameSource({
      initialState: { text: "CopyProbe", version: 0 },
      render: (state) => createElement("text", { selectable: true }, state.text),
    });
    const app = createSourceApp({ ...appOptions(new TestInput(), new TestOutput()), source });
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

function startupSelectionState<State>(
  app: SytuiApp<State>,
  session: FramedFakeNativeSession,
  controller: TextSelectionController,
  notifications: number,
): Readonly<Record<string, unknown>> {
  const applied = session.lastAppliedCommit(),
    nativeFrame = applied?.nativeFrame;
  const frame = controller.frame,
    artifacts = app.interaction.artifacts;
  return {
    app: app.snapshot,
    lastError:
      app.lastError === null
        ? null
        : app.lastError instanceof Error
          ? app.lastError.name
          : typeof app.lastError,
    commits: session.commits.length,
    notifications,
    sameController: app.textSelection === controller,
    native:
      applied === null
        ? null
        : {
            transaction: applied.transaction,
            scene: applied.sceneRevision,
            root: applied.rootEpoch,
            columns: applied.columns,
            rows: applied.rows,
            frame:
              nativeFrame === undefined
                ? null
                : {
                    fingerprint: nativeFrame.frameHash.slice(0, 64),
                    columns: nativeFrame.columns,
                    rows: nativeFrame.rows,
                    spans: nativeFrame.spans.length,
                    cells: nativeFrame.cells?.length,
                  },
          },
    controller:
      frame === null
        ? null
        : {
            columns: frame.columns,
            rows: frame.rows,
            spans: frame.spans.length,
            cells: frame.cells?.length,
            revision: controller.snapshot.revision.toString(),
          },
    artifacts:
      artifacts === null
        ? null
        : { scene: artifacts.sceneRevision, session: artifacts.sessionGeneration },
  };
}

function completeStartupAssertions(results: readonly PromiseSettledResult<unknown>[]): void {
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "startup assertions and cleanup failed", {
      cause: failures[0],
    });
}

describe("native-owned initial presentation availability", () => {
  it("does not turn normal startup frame installation into an unavailable paint request", async () => {
    const session = new FramedFakeNativeSession();
    session.nativeFrameFactory = modelSelectionFrame;
    registerLoadedNativeSession(session);
    const controller = new TextSelectionController();
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
      textSelection: controller,
    });
    let installations = 0;
    const unsubscribe = controller.subscribe(() => {
      installations += 1;
    });
    const asserted = await observeSettlement(
      (async () => {
        expect(app.textSelection).toBe(controller);
        const started = await app.start();
        const afterStart = startupSelectionState(app, session, controller, installations);
        const committed = session.commits.length;
        try {
          await app.whenIdle();
        } catch (cause: unknown) {
          throw new Error(
            `startup publication join failed: ${JSON.stringify({
              started,
              afterStart,
              afterIdle: startupSelectionState(app, session, controller, installations),
            })}`,
            { cause },
          );
        }
        const evidence = JSON.stringify({
          started,
          afterStart,
          afterIdle: startupSelectionState(app, session, controller, installations),
        });
        expect(committed, evidence).toBeGreaterThan(0);
        expect(installations, evidence).toBeGreaterThan(0);
        expect(session.lastAppliedCommit()?.nativeFrame, evidence).toMatchObject({
          columns: 20,
          rows: 4,
          spans: [{ text: "a", selectable: true }],
        });
        expect(controller.frame, evidence).toMatchObject({
          columns: 20,
          rows: 4,
          spans: [{ text: "a", selectable: true }],
        });
        expect(controller.frame?.cells, evidence).toHaveLength(80);
        expect(controller.frame?.cells?.[0], evidence).toMatchObject({
          kind: "head",
          spanId: "1",
          selectable: true,
        });

        expect(app.lastError, evidence).toBeNull();
        expect(session.commits, evidence).toHaveLength(committed);
        expect(controller.snapshot.selection, evidence).toBeNull();
        await app.whenIdle();
        const afterSecondIdle = JSON.stringify(
          startupSelectionState(app, session, controller, installations),
        );
        expect(app.lastError, afterSecondIdle).toBeNull();
        expect(session.commits, afterSecondIdle).toHaveLength(committed);
        expect(controller.snapshot.selection, afterSecondIdle).toBeNull();
      })(),
      NO_DISPOSAL_OBSERVER,
    );
    unsubscribe();
    const closed = await observeSettlement(
      (async () => {
        await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
        expect(app.lastError).toBeNull();
        expect(session.disposeCalls()).toBe(0);
      })(),
      NO_DISPOSAL_OBSERVER,
    );
    const disposed = await Promise.allSettled([
      Promise.resolve().then(() => session.dispose()),
      Promise.resolve().then(() => controller.dispose()),
    ]);
    completeStartupAssertions([asserted, closed, ...disposed]);
  });

  it("keeps startup/no-op decisions and real range changes free of errors under native output", async () => {
    const session = new FramedFakeNativeSession();
    let factories = 0;
    let selection: NativeTextSelection | undefined;
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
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
      // Native-owned output paints the selection in its next commit; a range
      // change before the session starts neither fails nor opens a session.
      selection = { anchor: { row: 0, column: 0 }, extent: { row: 0, column: 1 } };
      bridge.requestSelectionPaint({ event: { ...event }, handled: true, changed: true });
      expect(bridge.lastError).toBeNull();
      expect(factories).toBe(0);
      expect(session.commits).toEqual([]);
      await expect(bridge.whenIdle()).resolves.toBeUndefined();
    } finally {
      await bridge.dispose();
      session.dispose();
    }
  });
});

const NO_DISPOSAL_OBSERVER = (): void => undefined;

class ZeroOutputPaintSession extends FramedFakeNativeSession {
  deferApplicationUntilBound = false;
  #beforeBinding: NativeAppliedCommit | null = null;
  #applicationHeld = false;
  override lastAppliedCommit(): NativeAppliedCommit | null {
    return this.#applicationHeld ? this.#beforeBinding : super.lastAppliedCommit();
  }
  releaseApplication(): void {
    this.deferApplicationUntilBound = false;
    this.#applicationHeld = false;
    this.#beforeBinding = null;
  }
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
    const before = super.lastAppliedCommit();
    const acknowledgement = super.commitWithContext(bytes, context);
    if (this.deferApplicationUntilBound) {
      this.#beforeBinding = before;
      this.#applicationHeld = true;
    }
    // Model a worker's zero-byte applied result, not native renderer behavior.
    let record = this.peekOutputWithProvenance();
    while (record !== null) {
      this.drainOutputWithProvenance(record.total);
      record = this.peekOutputWithProvenance();
    }
    return acknowledgement;
  }
}

function modelSelectionFrame(
  transaction: string,
  viewport: Pick<NativeCommitContext, "columns" | "rows"> = { columns: 80, rows: 24 },
): NativeFrameSnapshot {
  return {
    frameHash: transaction,
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: viewport.columns,
    rows: viewport.rows,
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
    cells: Array.from({ length: viewport.columns * viewport.rows }, (_value, index) =>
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

function includesFailure(
  value: unknown,
  expected: Error | string,
  seen = new Set<unknown>(),
): boolean {
  if (
    value === expected ||
    (typeof expected === "string" && value instanceof Error && value.message === expected)
  )
    return true;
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

interface PaintAdmissionHooks {
  readonly application?: "eager" | "delayed";
  readonly omitFrame?: boolean;
  readonly beforeReservation?: (ticket: NativeSelectionPaintTicket) => void;
  readonly beforeSubmission?: (ticket: NativeSelectionPaintTicket) => void;
  readonly beforeAdmission?: (ticket: NativeSelectionPaintTicket) => void;
  readonly afterAdmission?: (ticket: NativeSelectionPaintTicket) => void;
}

function fulfilledResult<Value>(result: PromiseSettledResult<Value>): Value {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}
async function paintDiagnosticStage(
  stage: Promise<void>,
  job: Promise<PromiseSettledResult<unknown>>,
): Promise<void> {
  await Promise.race([
    stage,
    job.then((result) => {
      fulfilledResult(result);
      throw new Error("native paint operation finished before the required diagnostic stage");
    }),
  ]);
}

async function rejectedBeforePaintOutput(
  model: Readonly<{
    job: Promise<PromiseSettledResult<unknown>>;
    outputWaiting: Promise<void>;
  }>,
): Promise<unknown> {
  const result = await Promise.race([
    model.job,
    model.outputWaiting.then(() => {
      throw new Error("refused paint unexpectedly reached its output stage");
    }),
  ]);
  return rejectionOf(result);
}

/** A real direct-root commit; each call changes the text so it carries the next transaction. */
function mountedBytes(h: ReturnType<typeof createHarness>, version: number): Uint8Array {
  h.root.render(
    createReactElement("view", null, createReactElement("text", null, `model${version}`)),
  );
  const commit = h.take();
  if (commit === null) throw new Error("the render produced no commit");
  return commit.encoded;
}

async function paintFailureModel(
  publication?: "reenter" | "unchanged",
  hooks: PaintAdmissionHooks = {},
) {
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
  const modelRoot = createHarness();
  let mounts = 0;
  const nextMount = (): Uint8Array => mountedBytes(modelRoot, (mounts += 1));
  session.nativeFrameFactory = modelSelectionFrame;
  session.commitWithContext(nextMount(), context);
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
  let admissionFailure: Readonly<{
    transaction: string | null;
    pending: boolean;
    cause: unknown;
  }> | null = null;
  let retirementSettled = false;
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
  // A real root tracker turns the app's native-only render into the prepared root its publication joins.
  const initialArtifacts = interaction.artifacts;
  if (initialArtifacts === null) throw new Error("model interaction has no artifacts");
  const roots = trackNativeRoot(() => ({
    nativeOnly: true as const,
    nativeFrameId: "1",
    artifacts: initialArtifacts,
    reuseArtifacts: true as const,
    onPrepare: () => host.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" }),
  }));
  // The paint re-presents the root the app already published, so its attempt joins that root again.
  const rootListeners = new Set<(commit: NativeRootCommit) => void>();
  let publishedRoot: NativeRootCommit | null = null;
  const rootSource = {
    subscribe: (listener: (commit: NativeRootCommit) => void) => {
      rootListeners.add(listener);
      const unsubscribe = roots.subscribe(listener);
      return () => {
        rootListeners.delete(listener);
        unsubscribe();
      };
    },
  };
  roots.subscribe((commit) => {
    if (commit.phase === "prepared") publishedRoot ??= commit;
  });
  const rootContext = {
    ...renderContext,
    interaction: { ...renderContext.interaction, viewport: { columns: 80, rows: 24 } },
  };
  const app = createTerminalApp({
    host: host.host,
    interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    beforeHostClose: () => retirement ?? Promise.resolve(),
    render: () => roots.renderRoot(element, rootContext),
  });
  const owner = {};
  const source = createTestFrameSource({
    initialState: { version: 0 },
    render: () => createElement("text", null, "ready"),
  });
  const originalSource = source.getSnapshot();
  const controller = new TextSelectionController();
  controller.setFrame(baselineApplied.nativeFrame);
  const runtime = new NativeFacadeRuntime({
    source,
    rootCommitSource: rootSource,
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
        const result = { encoded: nextMount() };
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
      dispose: () => {},
    },
    onCommitAdmitted: (acknowledgement, submission, recoveryFor, kind) => {
      const active = ticket;
      if (active === null) throw new Error("paint admission has no active ticket");
      hooks.beforeAdmission?.(active);
      try {
        admitted(acknowledgement, submission, recoveryFor, kind);
      } catch (cause: unknown) {
        admissionFailure = {
          transaction: active.transaction,
          pending:
            runtime.pendingCommits.get(acknowledgement.transaction)?.selectionPaint === active,
          cause,
        };
        throw cause;
      }
      session.releaseApplication();
      hooks.afterAdmission?.(active);
    },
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
  // The route bridge registers the native layout bridge; the model's zero-output session never
  // projects a layout, so the initial direct-path root publishes before the bridge exists.
  const routeBridge = new NativeInteractionRouteBridge({
    interaction,
    sessionGeneration: "1",
    routeGeneration: "1",
  });
  const initial = routeBridge.publish(
    nativeEvidence(baseline, artifacts, baselineApplied.geometry, []),
  );
  if (!initial.ok) throw new Error(initial.error.remedy);
  runtime.nativeRouteBridge = routeBridge;
  const ticketContext = { ...context };
  if (hooks.omitFrame === true) delete ticketContext.frame;
  ticket = new NativeSelectionPaintTicket(
    ticketContext,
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
          retirementSettled = true;
          return undefined;
        },
        (error: unknown) => {
          trace.push("native-retired");
          retirementSettled = true;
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
          ...(publishedRoot?.artifacts === undefined ? {} : { artifacts: publishedRoot.artifacts }),
          reuseArtifacts: true as const,
          onPrepare: () => {
            host.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" });
            hooks.beforeReservation?.(active);
            if (publishedRoot === null) throw new Error("model has no published root");
            for (const listener of rootListeners) listener(publishedRoot);
          },
          onAbort: () => active.fail(primary),
        },
        prepare: (attempt, lease, signal) => active.prepare(attempt, lease, signal),
        deliver: (transaction) =>
          active.deliver(transaction, () => {
            if (beforeSubmission) throw primary;
            hooks.beforeSubmission?.(active);
            session.deferApplicationUntilBound = hooks.application === "delayed";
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
    admissionFailure: () => admissionFailure,
    changeSource: () => source.setState({ version: 1 }),
    foreignBytes: nextMount,
    state: () => ({
      ackSettled,
      jobSettled,
      hostSettled,
      published,
      outputCalls,
      sourceVersion: source.getSnapshot().version,
      retirementSettled,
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

const INVALID_PAINT_TRANSACTIONS = [
  "",
  "0",
  "00",
  "01",
  " 2",
  "2 ",
  "+2",
  "-2",
  "2.0",
  "2e0",
  "1",
  "18446744073709551616",
] as const;
function refuseInvalidPaintTransactions(ticket: NativeSelectionPaintTicket): void {
  for (const transaction of INVALID_PAINT_TRANSACTIONS) {
    expect(() => ticket.bind(transaction)).toThrow(
      /canonical positive uint64|fresh admitted transaction/,
    );
    expect(ticket.transaction).toBeNull();
  }
}
function queuedPaint(queue: readonly NativeFacadePendingCommit[]): NativeFacadePendingCommit {
  const pending = queue[0];
  if (pending === undefined) throw new Error("paint submission was not queued");
  return pending;
}
function mismatchPaintSubmission(
  queue: NativeFacadePendingCommit[],
  kind: "bytes" | "context",
): void {
  const pending = queuedPaint(queue);
  queue[0] =
    kind === "bytes"
      ? { ...pending, bytes: new Uint8Array() }
      : { ...pending, context: { ...pending.context, rootEpoch: "2" } };
}
/** A foreign worker commit in the paint's context; its own batch carries a distinct transaction. */
function foreignPaintApplication(
  session: ZeroOutputPaintSession,
  queue: readonly NativeFacadePendingCommit[],
  foreignBytes: () => Uint8Array,
): void {
  session.commitWithContext(foreignBytes(), queuedPaint(queue).context);
}
function applyForeignPaintRoot(session: ZeroOutputPaintSession): void {
  const before = session.lastAppliedCommit();
  if (before === null || before.geometry === undefined || before.geometry.witness === undefined)
    throw new Error("paint baseline has no witnessed geometry");
  const geometry = before.geometry,
    witness = before.geometry.witness;
  session.appliedCommitFactory = (transaction) => ({
    ...before,
    transaction,
    rootEpoch: "2",
    nativeFrame: modelSelectionFrame(transaction),
    geometry: { ...geometry, witness: { ...witness, transaction, rootEpoch: "2" } },
  });
}

describe("paint failure JS lifecycle model", () => {
  it("refuses unprepared, unreserved, malformed, stale and duplicate binding without preventing the exact paint", async () => {
    const model = await paintFailureModel("unchanged", {
      beforeReservation: (ticket) => expect(() => ticket.bind("2")).toThrow(/cannot bind/),
      beforeSubmission: refuseInvalidPaintTransactions,
      afterAdmission: (ticket) => {
        expect(ticket.transaction).toBe("2");
        expect(() => ticket.bind("2")).toThrow(/cannot bind/);
        expect(() => ticket.bind("3")).toThrow(/cannot bind/);
        expect(ticket.transaction).toBe("2");
      },
    });
    let host: Promise<PromiseSettledResult<unknown>> | null = null;
    try {
      expect(() => model.active.bind("2")).toThrow(/cannot bind/);
      expect(model.active.transaction).toBeNull();
      expect(model.session.commits).toHaveLength(1);
      host = model.start(false);
      fulfilledResult(await model.job);
      fulfilledResult(await host);
      expect(model.session.commits).toHaveLength(2);
      expect(model.runtime.lastNativeCommit?.transaction).toBe("2");
      expect(model.state()).toMatchObject({ published: 1, outputCalls: 0 });
      expect(model.runtime.lastError).toBeNull();
    } finally {
      await model.settle();
      await host;
    }
  });

  it("retains real admitted T2 when eager foreign T3 fails its application guard", async () => {
    let beforeAdmission = NO_DISPOSAL_OBSERVER;
    const model = await paintFailureModel(undefined, { beforeAdmission: () => beforeAdmission() });
    beforeAdmission = () =>
      foreignPaintApplication(model.session, model.runtime.pendingCommitQueue, model.foreignBytes);
    const host = model.start(false);
    try {
      const failure = await rejectedBeforePaintOutput(model);
      expect(
        includesFailure(failure, "native selection paint lost its exact applied transaction"),
      ).toBe(true);
      expect(model.admissionFailure()).toMatchObject({ transaction: "2", pending: true });
      expect(model.active.transaction).toBe("2");
      expect(model.session.commits).toHaveLength(3);
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
      expect(model.host.writes).toEqual([]);
    } finally {
      await model.settle();
      await host;
    }
  });

  it("retains admitted T2 when an actual source update invalidates its owner guard", async () => {
    let beforeAdmission = NO_DISPOSAL_OBSERVER;
    const model = await paintFailureModel(undefined, { beforeAdmission: () => beforeAdmission() });
    beforeAdmission = model.changeSource;
    const host = model.start(false);
    try {
      expect(includesFailure(await rejectedBeforePaintOutput(model), model.primary)).toBe(true);
      expect(model.admissionFailure()).toMatchObject({
        transaction: "2",
        pending: true,
        cause: model.primary,
      });
      expect(model.active.transaction).toBe("2");
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ sourceVersion: 1, published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });

  it("refuses a missing prepared frame before retaining an unusable ticket transaction", async () => {
    const model = await paintFailureModel(undefined, { omitFrame: true });
    const host = model.start(false);
    try {
      expect(
        includesFailure(
          await rejectedBeforePaintOutput(model),
          "native paint cannot bind another admitted transaction",
        ),
      ).toBe(true);
      expect(model.admissionFailure()).toMatchObject({ transaction: null, pending: true });
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });

  it.each(["bytes", "context"] as const)(
    "refuses unmatched submitted %s before granting ticket custody",
    async (mismatch) => {
      let beforeAdmission = NO_DISPOSAL_OBSERVER;
      const model = await paintFailureModel(undefined, {
        beforeAdmission: () => beforeAdmission(),
      });
      beforeAdmission = () => mismatchPaintSubmission(model.runtime.pendingCommitQueue, mismatch);
      const host = model.start(false);
      try {
        expect(
          includesFailure(
            await rejectedBeforePaintOutput(model),
            "native admission cannot be linked to its retained commit",
          ),
        ).toBe(true);
        expect(model.admissionFailure()).toMatchObject({ transaction: null, pending: false });
        expect((await host).status).toBe("rejected");
        expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
        expect(model.host.writes).toEqual([]);
      } finally {
        await model.settle();
        await host;
      }
    },
  );

  it("refuses foreign applied root geometry at full preflight even when its admitted transaction matches", async () => {
    const model = await paintFailureModel();
    applyForeignPaintRoot(model.session);
    const host = model.start(false);
    try {
      expect(
        includesFailure(
          await rejectedBeforePaintOutput(model),
          "native selection paint changed its admitted frame owner or content",
        ),
      ).toBe(true);
      expect(model.active.transaction).toBe("2");
      expect(model.admissionFailure()).toBeNull();
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
      expect(model.host.writes).toEqual([]);
    } finally {
      await model.settle();
      await host;
    }
  });

  it("holds the host lease through failed retirement after a frame subscriber changes source", async () => {
    const model = await paintFailureModel("reenter");
    const host = model.start(false);
    try {
      await paintDiagnosticStage(model.retirementStarted, host);
      fulfilledResult(await model.job);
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
      expect(model.runtime.disposed).toBe(true);
      expect(model.state().retirementSettled).toBe(false);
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

  it.each(["eager", "delayed"] as const)(
    "completes %s application when its frame subscriber leaves source custody unchanged",
    async (application) => {
      const model = await paintFailureModel("unchanged", { application });
      const beforeFrame = model.controller.frame;
      const host = model.start(false);
      try {
        fulfilledResult(await model.job);
        fulfilledResult(await host);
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
    },
  );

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
      expect(() => model.active.bind("2")).toThrow(/cannot bind/);
      expect(model.active.transaction).toBeNull();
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
      await paintDiagnosticStage(model.outputWaiting, model.job);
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
