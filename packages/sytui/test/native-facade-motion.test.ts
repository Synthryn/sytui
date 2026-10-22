import { describe, expect, it } from "vitest";

import {
  InputInteractionHost,
  createNativeInteractionRouteBridge,
  type InputInteractionArtifactSnapshot,
  type NativeAppliedCommit,
  type NativeCommitContext,
  type NativeInteractionGeometry,
  type NativeInteractionRouteBridge,
  type NativeMotionCommitAcknowledgement,
  type NativeMotionFrame,
  type NativeMotionStart,
  type NativeMotionStartRequest,
  type SemanticEventBatch,
} from "@sytui/host-node";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import { Text, View, createElement, decodeSliceMutationBatch } from "@sytui/jsx";

import { createNativeFacadeBridge } from "../src/native-facade.ts";
import { createNativeMeasuredScrollContext } from "../src/native-facade-context.ts";
import {
  handleNativeFacadeCommitAcknowledged,
  flushPendingNativePublications,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
} from "../src/native-facade-commit.ts";
import {
  FakeNativeSession,
  nativeInputEvidence,
  nativeInteractionArtifacts,
} from "./native-facade-fixtures.ts";

function appliedMotionCommit(
  transaction: string,
  context: NativeCommitContext,
  column: number,
  row: number,
): NativeAppliedCommit {
  const rect = { column, row, width: 4, height: 2 };
  const geometry: NativeInteractionGeometry = {
    geometryHash: transaction,
    witness: {
      transaction,
      sessionGeneration: context.sessionGeneration,
      sceneRevision: context.sceneRevision,
      rootEpoch: context.rootEpoch,
      columns: context.columns,
      rows: context.rows,
    },
    placements: [
      {
        node: "1",
        generation: "1",
        owner: null,
        nativeNode: "native-1",
        nativeOwner: null,
        rect,
        contentRect: rect,
        clippedRect: rect,
        scrollExtent: { width: 4, height: 2 },
        scrollOffset: { columns: 0, rows: 0 },
        visible: true,
        isOverlay: false,
        zIndex: 0,
        sourceOrder: 0,
      },
    ],
  };
  return {
    transaction,
    sessionGeneration: context.sessionGeneration,
    sceneRevision: context.sceneRevision,
    rootEpoch: context.rootEpoch,
    columns: context.columns,
    rows: context.rows,
    frame: context.frame,
    geometry,
  };
}

function firstMotionPlacement(applied: NativeAppliedCommit) {
  const placement = applied.geometry?.placements[0];
  if (placement === undefined) throw new Error("fixture placement missing");
  return placement;
}

function motionContext(): NativeCommitContext {
  return {
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 80,
    rows: 24,
    frame: "semantic-frame",
    targetBindings: [{ publicNode: "1", nativeNode: "native-1", generation: "1" }],
  };
}

function interactionFixture(artifacts = nativeInteractionArtifacts()) {
  const commands: string[] = [];
  const mouseEvents: Array<Readonly<{ column: number; row: number }>> = [];
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onCommand: (invocation) => {
      commands.push(invocation.commandId);
    },
    onMouse: (event) => {
      mouseEvents.push({ column: event.column, row: event.row });
    },
  });
  const replaced = interaction.replaceArtifacts(artifacts);
  if (!replaced.ok) throw new Error(replaced.error.code);
  const routeBridge = createNativeInteractionRouteBridge({
    interaction,
    sessionGeneration: "1",
    routeGeneration: "native-motion-test",
  });
  return { artifacts, commands, interaction, mouseEvents, routeBridge };
}

async function acknowledgeFacadeCommit(options: {
  readonly acknowledgement: { readonly accepted: boolean; readonly transaction: string };
  readonly applied: NativeAppliedCommit;
  readonly context: NativeCommitContext;
  readonly interaction: InputInteractionHost;
  readonly routeBridge: NativeInteractionRouteBridge;
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly currentArtifacts?: InputInteractionArtifactSnapshot | null;
  readonly pendingCommits?: Map<string, NativeFacadePendingCommit>;
  readonly committedScene?: NativeFacadePendingCommit;
  readonly pendingPublications?: NativeFacadePendingPublication[];
  readonly kind: "motion" | "reconciliation";
  readonly disposed?: boolean;
  readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit | null) => void;
  readonly onAcceptedMotionCommit?: (commit: NativeAppliedCommit) => void;
}): Promise<void> {
  const pendingPublications = options.pendingPublications ?? [];
  const currentArtifacts =
    options.currentArtifacts === undefined ? options.artifacts : options.currentArtifacts;
  const currentAuthority = () => ({
    artifacts: currentArtifacts,
    rootEpoch: options.context.rootEpoch,
    columns: options.context.columns,
    rows: options.context.rows,
  });
  await handleNativeFacadeCommitAcknowledged({
    acknowledgement: options.acknowledgement,
    applied: options.applied,
    kind: options.kind,
    submission: { bytes: Uint8Array.of(1), context: options.context },
    abortedRootEpochs: new Set(),
    pendingCommits: options.pendingCommits ?? new Map<string, NativeFacadePendingCommit>(),
    committedScene: options.committedScene,
    output: {
      removeRootEpoch: () => undefined,
      queue: () => Promise.resolve({ watermarkSettled: true }),
      settle: () => undefined,
      remember: () => undefined,
    },
    onNativeOutputCorrelation: undefined,
    onAcceptedAppliedCommit: options.onAcceptedAppliedCommit,
    onAcceptedMotionCommit: options.onAcceptedMotionCommit,
    disposed: () => options.disposed === true,
    failure: () => null,
    currentArtifacts,
    currentAuthority,
    deferPublicationUntilCommit: false,
    interaction: options.interaction,
    onPublished: () => undefined,
    pendingPublications,
    routeBridge: options.routeBridge,
    nativeRecoveryTransactions: new Set(),
    recoverableOutputFailure: () => null,
    clearRecoverableOutputFailure: () => undefined,
  });
}

function eventBatch(...events: SemanticEventBatch["events"]): SemanticEventBatch {
  return { revision: { major: 0, minor: 1 }, events };
}

function keyEvent(
  sequence: bigint,
): Extract<SemanticEventBatch["events"][number], { kind: "key" }> {
  return {
    kind: "key",
    sequence,
    target: null,
    token: null,
    key: "Enter",
    text: null,
    modifiers: [],
    modifierBits: 0,
    phase: "press",
  };
}

function pointerEvent(
  sequence: bigint,
  phase: "press" | "release",
  column: number,
  row: number,
): Extract<SemanticEventBatch["events"][number], { kind: "pointer" }> {
  return {
    kind: "pointer",
    sequence,
    target: null,
    pointer: 1n,
    phase,
    button: "primary",
    column,
    row,
    deltaColumn: 0,
    deltaRow: 0,
    modifiers: [],
    modifierBits: 0,
  };
}

function admission(sequence: string, transaction: string, sceneRevision = "1", rootEpoch = "1") {
  return {
    sequence,
    admissionId: `motion-${sequence}`,
    transaction,
    sceneRevision,
    rootEpoch,
  };
}

class MotionNativeSession extends FakeNativeSession {
  readonly starts: NativeMotionStartRequest[] = [];
  readonly frameTransactions: string[] = [];
  readonly cancellations: string[] = [];
  readonly sampledOpacity: string[] = [];
  readonly committedOpacity: string[] = [];
  readonly motionContexts: NativeCommitContext[] = [];
  holdMotion = false;
  pollLimit = Number.POSITIVE_INFINITY;
  pauseAfterIntermediate = false;
  rejectMotionFrames = false;
  failMotionCommit = false;
  readonly #frames = new Map<string, NativeMotionFrame>();
  readonly #polled = new Set<string>();
  #currentCommitContext: NativeCommitContext | undefined;
  #generation = 0;

  override commit(bytes: Uint8Array) {
    if (this.failMotionCommit && isMotionFrame(bytes)) {
      this.failMotionCommit = false;
      throw new Error("native motion frame output failed");
    }
    this.recordStyles(bytes);
    return super.commit(bytes);
  }

  override commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    this.recordStyles(bytes);
    this.#currentCommitContext = context;
    return super.commitWithContext(bytes, context);
  }

  private recordStyles(bytes: Uint8Array): void {
    for (const operation of decodeSliceMutationBatch(bytes).operations) {
      if (
        operation.kind === "set-style" &&
        operation.name === "opacity" &&
        operation.value.kind === "integer"
      ) {
        this.committedOpacity.push(operation.value.value.toString(10));
      }
    }
  }

  startMotion(request: NativeMotionStartRequest): NativeMotionStart {
    this.starts.push(request);
    this.#frames.clear();
    this.#polled.clear();
    const generation = String(++this.#generation);
    const firstTrack = request.tracks[0];
    if (firstTrack === undefined) throw new Error("motion request has no tracks");
    const frame = motionFrame(request, generation, "1", firstTrack.from, false);
    const intermediate = motionFrame(
      request,
      generation,
      "2",
      { ...firstTrack.to, raw: "500" },
      false,
    );
    const final = motionFrame(request, generation, "3", firstTrack.to, true);
    this.#frames.set(frame.sequence, frame);
    this.#frames.set(intermediate.sequence, intermediate);
    this.#frames.set(final.sequence, final);
    return {
      identity: request.identity,
      generation,
      frame,
      active: true,
      nextWakeMicros: "1000",
    };
  }

  pollMotion(maximum: number): readonly NativeMotionFrame[] {
    if (this.holdMotion) return [];
    const frames = [...this.#frames.values()]
      .filter((frame) => frame.sequence !== "1" && !this.#polled.has(frame.sequence))
      .slice(0, Math.min(maximum, this.pollLimit))
      .map((frame) => {
        this.#polled.add(frame.sequence);
        return frame;
      });
    if (this.pauseAfterIntermediate && frames.some((frame) => frame.sequence === "2")) {
      this.holdMotion = true;
    }
    return frames;
  }

  nextMotionWake(): string | null {
    return this.pendingMotion() === 0 ? null : "1000";
  }

  motionWakeDelayMicros(): string | null {
    return this.pendingMotion() === 0 ? null : "1000";
  }

  pendingMotion(): number {
    return Math.max(0, this.#frames.size - 1 - this.#polled.size);
  }

  commitMotionFrame(
    _identity: string,
    _generation: string,
    sequence: string,
    transaction: string,
    accepted: boolean,
  ): NativeMotionCommitAcknowledgement {
    if (accepted) {
      this.frameTransactions.push(transaction);
      if (this.#currentCommitContext !== undefined)
        this.motionContexts.push(this.#currentCommitContext);
      const frame = this.#frames.get(sequence);
      const value = frame?.values[0];
      if (value?.raw !== null && value?.raw !== undefined) this.sampledOpacity.push(value.raw);
    }
    if (accepted && this.rejectMotionFrames) {
      this.rejectMotionFrames = false;
      return {
        accepted: false,
        active: false,
        cancelled: true,
        transaction,
        nextWakeMicros: null,
      };
    }
    const active = accepted && sequence !== "3";
    return {
      accepted,
      active,
      cancelled: !accepted,
      transaction,
      nextWakeMicros: active ? "1000" : null,
    };
  }

  cancelMotion(identity: string, generation: string): boolean {
    this.cancellations.push(`${identity}:${generation}`);
    return true;
  }
}

function motionFrame(
  request: NativeMotionStartRequest,
  generation: string,
  sequence: string,
  value: NativeMotionStartRequest["tracks"][number]["from"],
  finalFrame: boolean,
): NativeMotionFrame {
  return {
    identity: request.identity,
    generation,
    sequence,
    timeMicros: String(Number(sequence) * 1_000),
    phase: finalFrame ? "after" : "active",
    progress: finalFrame ? 10_000 : Number(sequence) === 1 ? 0 : 5_000,
    easedProgress: finalFrame ? 10_000 : Number(sequence) === 1 ? 0 : 5_000,
    finalFrame,
    values: request.tracks.map(({ property }) => ({ ...value, property })),
  };
}

function isMotionFrame(bytes: Uint8Array): boolean {
  const batch = decodeSliceMutationBatch(bytes);
  return (
    batch.operations.some((operation) => operation.kind === "set-style") &&
    batch.operations.every(
      (operation) => operation.kind === "set-style" || operation.kind === "commit",
    )
  );
}

function motionFixture() {
  let opacity = 0;
  let motionEnabled = true;
  const subscription: { current: (() => void) | null } = { current: null };
  const source = {
    getSnapshot: () => ({ opacity, motionEnabled }),
    subscribe: (listener: () => void): (() => void) => {
      subscription.current = listener;
      return () => {
        subscription.current = null;
      };
    },
    render: (value: { readonly opacity: number; readonly motionEnabled: boolean }) =>
      View({
        children: [
          Text({
            className: value.motionEnabled ? "transition-opacity duration-200" : "transition-none",
            style: { paint: { opacity: value.opacity } },
            text: "motion",
          }),
        ],
      }),
    dispose: () => {
      subscription.current = null;
    },
  };
  const session = new MotionNativeSession();
  const bridge = createNativeFacadeBridge({
    source,
    viewport: { columns: 80, rows: 24 },
    sessionFactory: () => session,
  });
  return {
    bridge,
    session,
    update: (): void => {
      opacity = 1;
      subscription.current?.();
    },
    disableMotion: (): void => {
      motionEnabled = false;
      subscription.current?.();
    },
  };
}

function lifecycleReplacementFixture() {
  let phase = 0;
  const subscription: { current: (() => void) | null } = { current: null };
  const source = {
    getSnapshot: () => phase,
    subscribe: (listener: () => void): (() => void) => {
      subscription.current = listener;
      return () => {
        subscription.current = null;
      };
    },
    render: (value: number) =>
      View({
        children: [
          value < 2
            ? createElement(
                "input",
                {
                  className: "transition-opacity duration-200",
                  value: "motion",
                  style: { paint: { opacity: value === 0 ? 0 : 1 } },
                },
                undefined,
                "motion",
              )
            : createElement(
                "view",
                {
                  className: "transition-opacity duration-200",
                  lifecycleMotion: {
                    enter: { paint: { opacity: 0 } },
                    exit: { paint: { opacity: 0 } },
                  },
                  style: { paint: { opacity: 1 } },
                },
                undefined,
                "motion",
              ),
        ],
      }),
    dispose: () => {
      subscription.current = null;
    },
  };
  const session = new MotionNativeSession();
  const bridge = createNativeFacadeBridge({
    source,
    viewport: { columns: 80, rows: 24 },
    sessionFactory: () => session,
  });
  return {
    bridge,
    session,
    update: (next: number): void => {
      phase = next;
      subscription.current?.();
    },
  };
}

describe("native facade motion integration", () => {
  it("preserves modal ownership when motion arrives after its semantic commit leaves the queue", async () => {
    const base = nativeInteractionArtifacts();
    const fixture = interactionFixture({
      ...base,
      targets: base.targets.map((target) => ({ ...target, layer: "modal" as const })),
      hitRegions: base.hitRegions.map((region) => ({ ...region, layer: "modal" as const })),
      focusScopes: [
        { id: "root", nodeIds: [] },
        { id: "modal:1", parentId: "root", modal: true, nodeIds: [1n] },
      ],
    });
    const context = {
      ...motionContext(),
      targetBindings: [{ publicNode: "1", nativeNode: "1", generation: "1" }],
    };
    const applied = appliedMotionCommit("2", context, 5, 6);
    const retained = firstMotionPlacement(applied);
    const modalScope = { node: "1", nativeNode: "1", generation: "1" };
    const committedScene: NativeFacadePendingCommit = {
      bytes: Uint8Array.of(1),
      context,
      artifacts: fixture.artifacts,
      nativeOverlayPlan: {
        overlays: [],
        retainedNativeNodes: new Set(["1"]),
        bindings: new Map([
          [
            "99",
            {
              semanticNode: "1",
              semanticOwner: null,
              nativeNode: "1",
              generation: "1",
              nativeOwner: null,
              ownerGeneration: "1",
            },
          ],
        ]),
      },
    };
    const pendingCommits = new Map<string, NativeFacadePendingCommit>();
    try {
      await acknowledgeFacadeCommit({
        acknowledgement: { accepted: true, transaction: "2" },
        applied: {
          ...applied,
          geometry: {
            ...applied.geometry,
            geometryHash: "2",
            placements: [
              { ...retained, nativeNode: "1", modalScope, visible: false, clippedRect: null },
              {
                ...retained,
                node: "99",
                nativeNode: "99",
                owner: "1",
                nativeOwner: "1",
                isOverlay: true,
                zIndex: 2,
                sourceOrder: 1,
                modalScope,
              },
            ],
          },
        },
        context,
        interaction: fixture.interaction,
        routeBridge: fixture.routeBridge,
        artifacts: fixture.artifacts,
        committedScene,
        pendingCommits,
        kind: "motion",
      });
      expect(pendingCommits.size).toBe(0);
      expect(fixture.routeBridge.evidenceRevision).toBe("1");
      const routed = await fixture.routeBridge.dispatchBatchAsync(
        eventBatch(pointerEvent(1n, "press", 6, 7)),
        [admission("1", "2")],
      );
      expect(routed[0]).toMatchObject({ ok: true, value: { targetId: 1n } });
    } finally {
      fixture.routeBridge.close();
      await fixture.routeBridge.whenClosed();
      await fixture.interaction.close();
    }
  });

  it("publishes the applied motion witness for current keyboard and hit geometry", async () => {
    const fixture = interactionFixture();
    expect(fixture.routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const beforeMotion = await fixture.routeBridge.dispatchBatchAsync(
      eventBatch(pointerEvent(1n, "press", 0, 0), pointerEvent(2n, "release", 0, 0)),
      [admission("1", "1"), admission("2", "1")],
    );
    expect(beforeMotion[0]).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(beforeMotion[1]).toMatchObject({ ok: true, value: { targetId: 1n } });

    const context = motionContext();
    await acknowledgeFacadeCommit({
      acknowledgement: { accepted: true, transaction: "2" },
      applied: appliedMotionCommit("2", context, 5, 6),
      context,
      interaction: fixture.interaction,
      routeBridge: fixture.routeBridge,
      artifacts: fixture.artifacts,
      kind: "motion",
    });

    const afterMotion = await fixture.routeBridge.dispatchBatchAsync(
      eventBatch(keyEvent(3n), pointerEvent(4n, "press", 6, 7), pointerEvent(5n, "release", 6, 7)),
      [admission("3", "2"), admission("4", "2"), admission("5", "2")],
    );
    expect(afterMotion).toHaveLength(3);
    expect(afterMotion[0]).toMatchObject({ ok: true });
    expect(afterMotion[1]).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(fixture.commands).toEqual(["activate"]);

    const oldGeometryClick = await fixture.routeBridge.dispatchBatchAsync(
      eventBatch(pointerEvent(6n, "press", 0, 0)),
      [admission("6", "2")],
    );
    expect(oldGeometryClick[0]).toMatchObject({ ok: true, value: { targetId: null } });

    const stale = await fixture.routeBridge.dispatchBatchAsync(eventBatch(keyEvent(7n)), [
      admission("7", "1"),
    ]);
    const foreign = await fixture.routeBridge.dispatchBatchAsync(eventBatch(keyEvent(7n)), [
      admission("7", "2", "9"),
    ]);
    expect(stale[0]).toMatchObject({ ok: false });
    expect(foreign[0]).toMatchObject({ ok: false });
    expect(fixture.commands).toEqual(["activate"]);

    fixture.routeBridge.close();
    await fixture.routeBridge.whenClosed();
    await fixture.interaction.close();
  });

  it("defers applied motion evidence until its matching semantic commit", async () => {
    const fixture = interactionFixture();
    const context = motionContext();
    const measuredContext = createNativeMeasuredScrollContext();
    measuredContext.recordArtifacts(fixture.artifacts);
    measuredContext.acceptedCommitCallbacks.onAcceptedAppliedCommit(
      appliedMotionCommit("1", context, 0, 0),
    );
    const staleLookup = measuredContext.forViewport({ columns: 80, rows: 24 });
    expect(staleLookup("1")).not.toBeNull();
    const pendingCommits = new Map<string, NativeFacadePendingCommit>([
      ["1", { bytes: Uint8Array.of(9), context, artifacts: fixture.artifacts }],
    ]);
    const pendingPublications: NativeFacadePendingPublication[] = [];
    await acknowledgeFacadeCommit({
      acknowledgement: { accepted: true, transaction: "2" },
      applied: appliedMotionCommit("2", context, 5, 6),
      context,
      interaction: fixture.interaction,
      routeBridge: fixture.routeBridge,
      artifacts: fixture.artifacts,
      currentArtifacts: null,
      pendingCommits,
      pendingPublications,
      kind: "motion",
      onAcceptedMotionCommit: measuredContext.acceptedCommitCallbacks.onAcceptedMotionCommit,
    });
    expect(staleLookup("1")).toBeNull();
    expect(measuredContext.forViewport({ columns: 80, rows: 24 })("1")).toBeNull();
    expect(pendingPublications).toHaveLength(1);
    expect(fixture.routeBridge.evidenceRevision).toBeNull();

    await acknowledgeFacadeCommit({
      acknowledgement: { accepted: true, transaction: "1" },
      applied: appliedMotionCommit("1", context, 0, 0),
      context,
      interaction: fixture.interaction,
      routeBridge: fixture.routeBridge,
      artifacts: fixture.artifacts,
      currentArtifacts: fixture.artifacts,
      pendingCommits,
      pendingPublications,
      kind: "reconciliation",
      onAcceptedAppliedCommit: measuredContext.acceptedCommitCallbacks.onAcceptedAppliedCommit,
    });
    expect(measuredContext.forViewport({ columns: 80, rows: 24 })("1")).toBeNull();
    expect(fixture.routeBridge.evidenceRevision).toBe("1");

    flushPendingNativePublications(
      {
        interaction: fixture.interaction,
        onPublished: () => undefined,
        pendingPublications,
        routeBridge: fixture.routeBridge,
        currentAuthority: () => ({
          artifacts: fixture.artifacts,
          rootEpoch: context.rootEpoch,
          columns: context.columns,
          rows: context.rows,
        }),
      },
      context.rootEpoch,
    );
    expect(pendingPublications).toHaveLength(0);
    const routed = await fixture.routeBridge.dispatchBatchAsync(
      eventBatch(pointerEvent(1n, "press", 6, 7)),
      [admission("1", "2")],
    );
    expect(routed[0]).toMatchObject({ ok: true, value: { targetId: 1n } });

    const nextPending = new Map<string, NativeFacadePendingCommit>([
      ["3", { bytes: Uint8Array.of(3), context, artifacts: fixture.artifacts }],
    ]);
    await acknowledgeFacadeCommit({
      acknowledgement: { accepted: true, transaction: "3" },
      applied: appliedMotionCommit("3", context, 0, 0),
      context,
      interaction: fixture.interaction,
      routeBridge: fixture.routeBridge,
      artifacts: fixture.artifacts,
      pendingCommits: nextPending,
      kind: "reconciliation",
      onAcceptedAppliedCommit: measuredContext.acceptedCommitCallbacks.onAcceptedAppliedCommit,
    });
    expect(measuredContext.forViewport({ columns: 80, rows: 24 })("1")).toMatchObject({
      commit: { transaction: "3" },
      target: { node: "1" },
    });

    fixture.routeBridge.close();
    await fixture.routeBridge.whenClosed();
    await fixture.interaction.close();
  });

  it("does not publish an applied motion witness after facade disposal", async () => {
    const fixture = interactionFixture();
    expect(fixture.routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const context = motionContext();
    const pendingPublications: NativeFacadePendingPublication[] = [];
    await acknowledgeFacadeCommit({
      acknowledgement: { accepted: true, transaction: "2" },
      applied: appliedMotionCommit("2", context, 5, 6),
      context,
      interaction: fixture.interaction,
      routeBridge: fixture.routeBridge,
      artifacts: fixture.artifacts,
      pendingPublications,
      kind: "motion",
      disposed: true,
    });
    expect(pendingPublications).toHaveLength(0);
    const staleMotionAdmission = fixture.routeBridge.dispatchConsumed(
      keyEvent(1n),
      admission("1", "2"),
    );
    expect(staleMotionAdmission).toMatchObject({ ok: false });
    expect(fixture.commands).toEqual([]);

    fixture.routeBridge.close();
    await fixture.routeBridge.whenClosed();
    await fixture.interaction.close();
  });

  it("admits contextual motion frames and carries intermediate/final values", async () => {
    const fixture = motionFixture();
    await fixture.bridge.start();
    fixture.update();
    await fixture.bridge.flush();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await fixture.bridge.flush();

    expect(fixture.session.starts).toHaveLength(1);
    expect(fixture.session.starts[0]?.tracks[0]?.from).toMatchObject({
      kind: "fixed-point",
      raw: "0",
    });
    expect(fixture.session.starts[0]?.tracks[0]?.to).toMatchObject({
      kind: "fixed-point",
      raw: "1000",
    });
    expect(fixture.session.sampledOpacity).toEqual(["0", "500", "1000"]);
    expect(fixture.session.frameTransactions).toEqual(["3", "4", "5"]);
    const motionContexts = fixture.session.motionContexts;
    expect(motionContexts).toHaveLength(3);
    expect(motionContexts[0]).not.toHaveProperty("fullFrame");
    expect(motionContexts[0]).not.toHaveProperty("recoveryOfTransaction");
    expect(motionContexts.at(-1)).not.toHaveProperty("fullFrame");
    expect(motionContexts.at(-1)).not.toHaveProperty("recoveryOfTransaction");
    expect(fixture.session.commits).toHaveLength(5);
    await fixture.bridge.dispose();
  });

  it("cancels motion when native frame admission is rejected", async () => {
    const fixture = motionFixture();
    fixture.session.rejectMotionFrames = true;
    await fixture.bridge.start();
    fixture.update();
    await expect(fixture.bridge.flush()).rejects.toThrow(/native motion frame/u);
    await fixture.bridge.dispose().catch(() => undefined);
    expect(fixture.session.cancellations).toContain("2:1");
  });

  it("restores a declared target when motion is disabled at an intermediate frame", async () => {
    const fixture = motionFixture();
    fixture.session.holdMotion = true;
    await fixture.bridge.start();
    fixture.update();
    await fixture.bridge.flush();
    expect(fixture.session.sampledOpacity).toEqual(["0"]);
    expect(fixture.session.committedOpacity.at(-1)).toBe("0");

    fixture.session.holdMotion = false;
    fixture.session.pollLimit = 1;
    fixture.session.pauseAfterIntermediate = true;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await fixture.bridge.flush();
    expect(fixture.session.sampledOpacity).toEqual(["0", "500"]);
    expect(fixture.session.committedOpacity.at(-1)).toBe("128");

    fixture.disableMotion();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await fixture.bridge.flush();
    expect(fixture.session.cancellations).toContain("2:1");
    expect(fixture.session.committedOpacity.at(-1)).toBe("255");
    await fixture.bridge.dispose();
  });

  it("cancels motion when output fails before the frame witness", async () => {
    const fixture = motionFixture();
    await fixture.bridge.start();
    fixture.session.delayNextCommit = true;
    fixture.session.failNextDrainWithRecovery = true;
    fixture.update();
    await expect(fixture.bridge.flush()).rejects.toThrow(/native output failed/u);
    await fixture.bridge.dispose().catch(() => undefined);
    expect(fixture.session.cancellations).toContain("2:1");
  });

  it("cancels an active motion timeline during facade disposal", async () => {
    const fixture = motionFixture();
    fixture.session.holdMotion = true;
    await fixture.bridge.start();
    fixture.update();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await fixture.bridge.dispose();
    expect(fixture.session.cancellations).toContain("2:1");
  });

  it("does not cancel a replacement lifecycle owner with an old generation", async () => {
    const fixture = lifecycleReplacementFixture();
    await fixture.bridge.start();
    fixture.session.holdMotion = true;

    fixture.update(1);
    await fixture.bridge.flush();
    expect(fixture.session.cancellations).toEqual([]);

    fixture.update(2);
    await fixture.bridge.flush();
    expect(fixture.session.starts).toHaveLength(2);
    expect(fixture.session.cancellations).toEqual(["2:1"]);

    await fixture.bridge.dispose();
  });
});
