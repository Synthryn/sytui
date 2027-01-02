import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { type InteractionTarget } from "../../src/core/interaction-events.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeInteractionEvidence,
  NativeInteractionHitRegion,
  SemanticEvent,
  InputEvent,
  NativeInputRecord,
  NativeHitTestReceipt,
  NativeInputAdmission,
} from "../../src/host/index.ts";
import { attachNativeRecordHitTest } from "../../src/host/native-input-private.ts";

export const target = (
  nodeId: bigint,
  layer: InteractionTarget["layer"] = "content",
): InteractionTarget =>
  Object.freeze({
    nodeId,
    parentId: null,
    layer,
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled: false,
  });

export const identity = (node: bigint, generation = 1n) =>
  Object.freeze({ session: 1n, node, generation });

export function artifacts(): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    accessibility: accessibility.value,
    bindings: [
      {
        id: "activate",
        title: "Activate",
        source: "focused-component",
        keyboardRoutes: [{ keys: [{ key: "Enter" }] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    focusOrder: [1n, 2n],
    focusScopes: [{ id: "root", nodeIds: [1n, 2n] }],
    hitRegions: [
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 8, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [
      { childId: 1n, parentId: null },
      { childId: 2n, parentId: null },
    ],
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [target(1n), target(2n)],
  };
}

/** Evidence whose hit regions say where they are, as of a commit without native geometry. */
export type BoxedEvidence = Omit<NativeInteractionEvidence, "hitRegions"> & {
  readonly hitRegions: readonly NativeInteractionHitRegion[];
};

export function evidence(): BoxedEvidence {
  return {
    sessionGeneration: "1",
    sceneRevision: "1",
    commit: {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    },
    targets: [identity(1n), identity(2n)],
    hitRegions: [
      {
        target: identity(1n),
        owner: identity(1n),
        rect: { column: 1, row: 1, width: 5, height: 3 },
        layer: "modal",
        visible: true,
      },
      {
        target: identity(2n),
        owner: identity(2n),
        rect: { column: 10, row: 1, width: 5, height: 3 },
      },
    ],
    focusCandidates: [],
  };
}

export function keyEvent(
  targetId: bigint | null,
  key: string,
  generation = 1n,
  sequence = 1n,
): Extract<SemanticEvent, { readonly kind: "key" }> {
  return {
    kind: "key",
    sequence,
    target: targetId === null ? null : identity(targetId, generation),
    token: null,
    key,
    text: null,
    modifiers: [],
    modifierBits: 0,
    phase: "press",
  };
}

export function pointerEvent(
  targetId: bigint,
  phase: Extract<SemanticEvent, { readonly kind: "pointer" }>["phase"],
  column: number,
  sequence = 1n,
): Extract<SemanticEvent, { readonly kind: "pointer" }> {
  return {
    kind: "pointer",
    sequence,
    target: identity(targetId),
    pointer: 1n,
    phase,
    button: "primary",
    column,
    row: 2,
    deltaColumn: 0,
    deltaRow: 0,
    modifiers: [],
    modifierBits: 0,
  };
}

export function nativeInputRecord(
  sequence: number,
  event: InputEvent,
  hitTest?: NativeHitTestReceipt | null,
): NativeInputRecord {
  const record = {
    sequence: String(sequence),
    routeGeneration: "native-source",
    event,
    target: hitTest?.target ?? null,
  };
  if (hitTest !== undefined) attachNativeRecordHitTest(record, hitTest);
  return record;
}

export function nativeHitTest(targetId: bigint, sequence: number): NativeHitTestReceipt {
  return {
    sequence: String(sequence),
    admissionId: String(sequence),
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    pointerId: "1",
    owner: { session: "1", node: targetId.toString(), generation: "1" },
    target: { session: "1", node: targetId.toString(), generation: "1" },
    column: 2,
    row: 2,
    visibleRect: { column: 2, row: 2, width: 1, height: 1 },
    layer: "content",
    paintOrder: 99,
    captured: false,
    selectionStartAllowed: true,
  };
}

export function nativeInputAdmission(sequence: number): NativeInputAdmission {
  return {
    sequence: String(sequence),
    admissionId: String(sequence),
    transaction: "1",
    sceneRevision: "1",
    rootEpoch: "1",
  };
}
