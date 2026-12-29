import { describe, expect, it } from "vitest";

import {
  InputInteractionHost,
  createNativeInteractionRouteBridge,
  type InputInteractionArtifactSnapshot,
  type NativeAppliedCommit,
  type NativeCommitContext,
  type NativeInteractionGeometry,
  type NativeInteractionRouteBridge,
  type SemanticEventBatch,
} from "../src/host/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";

import { createNativeMeasuredScrollContext } from "../src/native-facade-context.ts";
import {
  handleNativeFacadeCommitAcknowledged,
  flushPendingNativePublications,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
} from "../src/native-facade-commit.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryRect,
} from "../src/host/native-geometry-model.ts";
import { nativeInputEvidence, nativeInteractionArtifacts } from "./native-facade-fixtures.ts";
import { omitUndefined, omitUndefinedFor } from "../src/runtime/optional.ts";

function hitRegion(nativeNode: string, rect: NativeGeometryRect): NativeGeometryHitRegion {
  const target = { node: "1", generation: "1", nativeNode };
  return {
    target,
    owner: target,
    rect,
    clipRect: rect,
    ownerSpan: rect,
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    paintOrder: 0,
  };
}

function appliedMotionCommit(
  transaction: string,
  context: NativeCommitContext,
  column: number,
  row: number,
): NativeAppliedCommit & { readonly geometry: NativeInteractionGeometry } {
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
    hitRegions: [hitRegion("native-1", rect)],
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
  return omitUndefined({
    transaction,
    sessionGeneration: context.sessionGeneration,
    sceneRevision: context.sceneRevision,
    rootEpoch: context.rootEpoch,
    columns: context.columns,
    rows: context.rows,
    frame: context.frame,
    geometry,
  });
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
  await handleNativeFacadeCommitAcknowledged(
    omitUndefinedFor<Parameters<typeof handleNativeFacadeCommitAcknowledged>[0]>({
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
    }),
  );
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
            hitRegions: [{ ...hitRegion("1", retained.rect), modalScope }],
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
});
