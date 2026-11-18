import { NativeSelectionPaintTicket } from "../src/selection-paint.ts";
import { NativeFacadeRuntime } from "../src/native-facade-construction.ts";
import { NativeFacadeCapabilities } from "../src/native-facade-capabilities.ts";
import { NativeFacadeOperations } from "../src/native-facade-operations.ts";

import {
  handleNativeFacadeCommitAcknowledged,
  type NativeFacadePendingCommit,
} from "../src/native-facade-commit.ts";
import { createNativeFacadeCommitAdmissionHandler } from "../src/native-facade-admission.ts";
import { nativeEvidence } from "../src/native-input-boundary.ts";
import { createHarness } from "./react/direct-helpers.ts";
import { requestTerminalPresentationRender } from "../src/host/render-publication-private.ts";
import { resource } from "./host/app-fixture.ts";

import { TextSelectionController } from "../src/controllers/index.ts";
import { expect } from "vitest";
import { createElement, createElement as createReactElement } from "react";
import {
  createFacadeInteractionHost,
  createTerminalApp,
  NativeInteractionRouteBridge,
  NativeOrchestrator,
  type NativeAppliedCommit,
  type NativeCommitContext,
  type NativeCommitEvidence,
  type NativeFrameSnapshot,
} from "../src/host/index.ts";
import { type SytuiApp } from "../src/index.ts";
import { trackNativeRoot } from "../src/native-facade.ts";
import type { NativeRootCommit } from "../src/native-root.ts";

import {
  renderContext,
  createNativeOutputHost,
  nativeInteractionArtifacts,
} from "./native-facade-fixtures.ts";
import { FramedFakeNativeSession, element } from "./native-facade-fake-session.ts";

import { createTestFrameSource } from "./support/host-source.ts";
import { omitUndefinedFor } from "../src/runtime/optional.ts";

export function applicationSelection<State>(app: SytuiApp<State>): TextSelectionController {
  const selection = app.textSelection;
  if (selection === undefined) throw new Error("application selection controller is unavailable");
  return selection;
}

export async function pointer<State>(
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

export function startupSelectionState<State>(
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

export function completeStartupAssertions(results: readonly PromiseSettledResult<unknown>[]): void {
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "startup assertions and cleanup failed", {
      cause: failures[0],
    });
}

export const NO_DISPOSAL_OBSERVER = (): void => undefined;

export class ZeroOutputPaintSession extends FramedFakeNativeSession {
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

export function modelSelectionFrame(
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

export function observeSettlement<Value>(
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

export function includesFailure(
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

export function paintLeaseBlocked(
  interaction: ReturnType<typeof createFacadeInteractionHost>,
): boolean {
  const acquired = interaction.acquirePublicationLease();
  if (!acquired.ok) return true;
  const released = interaction.releasePublicationLease(acquired.value);
  if (!released.ok) throw new Error(released.error.remedy);
  return false;
}

export interface PaintAdmissionHooks {
  readonly application?: "eager" | "delayed";
  readonly omitFrame?: boolean;
  readonly beforeReservation?: (ticket: NativeSelectionPaintTicket) => void;
  readonly beforeSubmission?: (ticket: NativeSelectionPaintTicket) => void;
  readonly beforeAdmission?: (ticket: NativeSelectionPaintTicket) => void;
  readonly afterAdmission?: (ticket: NativeSelectionPaintTicket) => void;
}

export function fulfilledResult<Value>(result: PromiseSettledResult<Value>): Value {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function paintDiagnosticStage(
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

export async function rejectedBeforePaintOutput(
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
export function mountedBytes(h: ReturnType<typeof createHarness>, version: number): Uint8Array {
  h.root.render(
    createReactElement("view", null, createReactElement("text", null, `model${version}`)),
  );
  const commit = h.take();
  if (commit === null) throw new Error("the render produced no commit");
  return commit.encoded;
}

export async function paintFailureModel(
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
        await handleNativeFacadeCommitAcknowledged(
          omitUndefinedFor<Parameters<typeof handleNativeFacadeCommitAcknowledged>[0]>({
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
          }),
        );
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

export const INVALID_PAINT_TRANSACTIONS = [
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

export function refuseInvalidPaintTransactions(ticket: NativeSelectionPaintTicket): void {
  for (const transaction of INVALID_PAINT_TRANSACTIONS) {
    expect(() => ticket.bind(transaction)).toThrow(
      /canonical positive uint64|fresh admitted transaction/,
    );
    expect(ticket.transaction).toBeNull();
  }
}

export function queuedPaint(
  queue: readonly NativeFacadePendingCommit[],
): NativeFacadePendingCommit {
  const pending = queue[0];
  if (pending === undefined) throw new Error("paint submission was not queued");
  return pending;
}

export function mismatchPaintSubmission(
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
export function foreignPaintApplication(
  session: ZeroOutputPaintSession,
  queue: readonly NativeFacadePendingCommit[],
  foreignBytes: () => Uint8Array,
): void {
  session.commitWithContext(foreignBytes(), queuedPaint(queue).context);
}

export function applyForeignPaintRoot(session: ZeroOutputPaintSession): void {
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

export function rejectionOf(result: PromiseSettledResult<unknown>): unknown {
  if (result.status !== "rejected") throw new Error("expected failed lifecycle result");
  return result.reason;
}
