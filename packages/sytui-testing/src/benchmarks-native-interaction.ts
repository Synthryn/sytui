import {
  createNativeSession,
  type InputInteractionReceipt,
  type NativeAppliedCommit,
  type NativeFrameSnapshot,
  type NativeGeometryHitRegion,
  type NativeInputDrain,
  type NativeInputRecord,
  type NativeInteractionGeometry,
  type NativeOverlay,
  type NativeSessionHandle,
} from "@sytui/host-node";
import type { JsonValue } from "@sytui/spec";

import { BenchmarkFailure, type BenchmarkPhase } from "./benchmarks.ts";
import {
  createNativeBenchmarkInteractionBridge,
  dispatchNativeInputRecord,
  nativeFrameEvidence,
  nativeOverlayFrameEvidence,
  nativeRectCenter,
  nativeRectIntersection,
  type NativeBridgeFixture,
  type NativeOverlayFrameEvidence,
  type NativeRect,
} from "./benchmarks-native-evidence.ts";
import type { NativeWorkloadCommit } from "./benchmarks-native-support.ts";

export {
  nativeFrameCellProof,
  nativeFrameProof,
  nativeFrameSpanProof,
  nativeRectCenter,
  nativeRectProof,
  nativeScrollProof,
  nativeSizeProof,
  nativeW01FrameEvidence,
} from "./benchmarks-native-evidence.ts";

type NativePhase = <Value>(name: BenchmarkPhase, work: () => Value) => Value;
type NativeW07Commit = (
  session: NativeSessionHandle,
  overlays: readonly NativeOverlay[],
) => NativeWorkloadCommit;
type NativePlacement = NativeInteractionGeometry["placements"][number];
type NativeModalScope = NonNullable<NativePlacement["modalScope"]>;
type NativeW07GeometryEvidence = Readonly<{
  readonly modalClipped: NonNullable<NativePlacement["clippedRect"]>;
  readonly modalPlacement: NativePlacement;
  readonly overlap: NativeRect;
  readonly popoverClipped: NonNullable<NativePlacement["clippedRect"]>;
  readonly popoverPlacement: NativePlacement;
  readonly scrollContainer: NativePlacement;
}>;

interface NativeW07FrameEvidence {
  readonly frame: NativeFrameSnapshot;
  readonly modal: NativeOverlayFrameEvidence;
  readonly popover: NativeOverlayFrameEvidence;
}

export interface NativeW07Interaction {
  readonly commit: NativeWorkloadCommit;
  readonly escape: NativeInputRecord;
  readonly escapeReceipt: InputInteractionReceipt;
  readonly focus: NativeInputRecord;
  readonly focusReceipt: InputInteractionReceipt;
  readonly frame: NativeFrameSnapshot;
  readonly frameEvidence: Readonly<{
    readonly modal: NativeOverlayFrameEvidence;
    readonly popover: NativeOverlayFrameEvidence;
  }>;
  readonly input: readonly NativeInputDrain[];
  readonly modalPlacement: NativeInteractionGeometry["placements"][number];
  readonly modalPointer: NativeInputRecord;
  readonly modalPointerReceipt: InputInteractionReceipt;
  readonly navigation: Readonly<{
    readonly activeScopeId: string;
    readonly after: bigint | null;
    readonly before: bigint | null;
    readonly contained: boolean;
    readonly restored: bigint | null;
  }>;
  readonly popoverPlacement: NativeInteractionGeometry["placements"][number];
  readonly popoverPointer: NativeInputRecord;
  readonly popoverPointerReceipt: InputInteractionReceipt;
  readonly scrollContainer: NativeInteractionGeometry["placements"][number];
}

const NATIVE_MAX_READY_CHECKS = 1_000_000;
const NATIVE_READY_YIELD_INTERVAL = 128;
const NATIVE_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));
const NATIVE_MAX_UINT64 = (1n << 64n) - 1n;

export function waitForNativeReadyCount(
  ready: () => number,
  transaction: string,
  minimum = 1,
): void {
  for (let attempt = 0; attempt < NATIVE_MAX_READY_CHECKS; attempt += 1) {
    if (ready() >= minimum) return;
    if (attempt % NATIVE_READY_YIELD_INTERVAL === 0) Atomics.wait(NATIVE_WAIT_CELL, 0, 0, 1);
  }
  throw new BenchmarkFailure(
    "SYTUI_BENCHMARK_WORKLOAD_FAILED",
    `native benchmark ${transaction} did not become ready`,
  );
}

export function nativeInputBytes(column: number, row: number): Uint8Array {
  return new TextEncoder().encode(`\u001b[I${nativePointerBytes(column, row)}`);
}

/** Build one native input admission that completes a primary pointer press. */
export function nativeInputBytesWithRelease(column: number, row: number): Uint8Array {
  return new TextEncoder().encode(
    `\u001b[I${nativePointerBytes(column, row)}${nativePointerReleaseBytes(column, row)}`,
  );
}

/** Build a pointer press/release pair without adding a terminal focus event. */
export function nativePointerBytesWithRelease(column: number, row: number): Uint8Array {
  return new TextEncoder().encode(
    `${nativePointerBytes(column, row)}${nativePointerReleaseBytes(column, row)}`,
  );
}

/** Build the terminal Escape key sequence without a pointer event. */
export function nativeEscapeBytes(): Uint8Array {
  return new TextEncoder().encode("\u001b[27u");
}

export function nativePointerBytes(column: number, row: number): string {
  if (!Number.isSafeInteger(column) || !Number.isSafeInteger(row) || column < 0 || row < 0) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native pointer coordinates are outside the terminal viewport",
    );
  }
  return `\u001b[<0;${column + 1};${row + 1}M`;
}

function nativePointerReleaseBytes(column: number, row: number): string {
  return `${nativePointerBytes(column, row).slice(0, -1)}m`;
}

export function nativeInput(
  session: NativeSessionHandle,
  bytes: Uint8Array,
  transaction: string,
): NativeInputDrain {
  const feed = session.feedInputWithAdmission;
  const drain = session.drainInputEventsWithProvenance;
  const ready = session.pendingReadyInputEvents;
  if (feed === undefined || drain === undefined || ready === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark artifact does not expose input provenance",
    );
  }
  const acknowledgement = feed.call(session, bytes);
  if (acknowledgement.count === 0 || acknowledgement.admissionId === null) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark input was not admitted",
    );
  }
  waitForNativeReadyCount(
    () => ready.call(session),
    `input ${acknowledgement.admissionId}`,
    acknowledgement.count,
  );
  const result = drain.call(session, acknowledgement.count);
  if (result.events === undefined || result.events.length !== acknowledgement.count) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark input did not publish lossless records",
    );
  }
  if (
    result.admissions.length !== acknowledgement.count ||
    result.admissions.some(
      (admission) =>
        admission.admissionId !== acknowledgement.admissionId ||
        admission.transaction !== transaction,
    )
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark input receipt does not match the applied commit",
    );
  }
  return result;
}

export function nativeInputProof(drain: NativeInputDrain): JsonValue {
  const proofs: JsonValue[] = [];
  for (const record of drain.events ?? []) {
    const target =
      record.target === null
        ? null
        : {
            generation: record.target.generation,
            node: record.target.node,
            session: record.target.session,
          };
    proofs.push({
      kind: record.event.type,
      routeGeneration: record.routeGeneration,
      sequence: record.sequence,
      target,
      ...(record.event.type === "focus" ? { focused: record.event.focused } : {}),
      ...(record.event.type === "key"
        ? {
            key: record.event.key,
            phase: record.event.eventType ?? "press",
          }
        : {}),
      ...(record.event.type === "mouse"
        ? {
            action: record.event.action,
            button: record.event.button,
            column: record.event.column,
            row: record.event.row,
          }
        : {}),
    });
  }
  return Object.freeze(proofs);
}

export function nativeInputRecord(
  drain: NativeInputDrain,
  kind: NativeInputRecord["event"]["type"],
  action?: Extract<NativeInputRecord["event"], { readonly type: "mouse" }>["action"],
): NativeInputRecord {
  const record = (drain.events ?? []).find(
    (candidate) =>
      candidate.event.type === kind &&
      (action === undefined ||
        (candidate.event.type === "mouse" && candidate.event.action === action)),
  );
  if (record === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark input did not publish a ${kind} receipt`,
    );
  }
  return record;
}
function nativeInteractionGeometry(commit: NativeWorkloadCommit): NativeInteractionGeometry {
  const geometry = commit.applied.geometry;
  if (geometry === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${commit.applied.transaction} did not publish geometry evidence`,
    );
  }
  return geometry;
}

function canonicalNativeIdentity(value: string, label: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `${label} must be a canonical unsigned 64-bit integer`,
    );
  }
  const parsed = BigInt(value);
  if (parsed === 0n || parsed > NATIVE_MAX_UINT64) {
    throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", `${label} is out of range`);
  }
  return value;
}

function sameNativeModalScope(left: NativeModalScope, right: NativeModalScope): boolean {
  return (
    left.node === right.node &&
    left.generation === right.generation &&
    left.nativeNode === right.nativeNode
  );
}

function validateNativeModalScopes(
  scopes: readonly (NativeModalScope | null | undefined)[],
  expected: NativeModalScope,
): void {
  for (const [index, scope] of scopes.entries()) {
    if (scope === undefined) continue;
    if (scope === null) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native benchmark modal geometry published a malformed modal scope at index ${index}`,
      );
    }
    const checked = Object.freeze({
      generation: canonicalNativeIdentity(
        scope.generation,
        `native benchmark modal scope ${index} generation`,
      ),
      nativeNode: canonicalNativeIdentity(
        scope.nativeNode,
        `native benchmark modal scope ${index} native node`,
      ),
      node: canonicalNativeIdentity(scope.node, `native benchmark modal scope ${index} node`),
    });
    if (!sameNativeModalScope(checked, expected)) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native benchmark modal geometry published a conflicting modal scope",
      );
    }
  }
}

function validateNativeModalRegionTargets(
  regions: readonly NativeGeometryHitRegion[],
  expected: NativeModalScope,
): void {
  for (const [index, region] of regions.entries()) {
    const target = Object.freeze({
      generation: canonicalNativeIdentity(
        region.target.generation,
        `native benchmark modal hit target ${index} generation`,
      ),
      nativeNode: canonicalNativeIdentity(
        region.target.nativeNode,
        `native benchmark modal hit target ${index} native node`,
      ),
      node: canonicalNativeIdentity(
        region.target.node,
        `native benchmark modal hit target ${index} node`,
      ),
    });
    if (!sameNativeModalScope(target, expected)) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native benchmark modal hit target identity does not match its retained placement",
      );
    }
  }
}

/** Bind W07's semantic modal target to the native geometry before publishing evidence. */
export function bindNativeBenchmarkModalScope(
  applied: NativeAppliedCommit,
  modalNode: number,
): NativeAppliedCommit {
  if (!Number.isSafeInteger(modalNode) || modalNode <= 0) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark modal target is not a positive node ID",
    );
  }
  const geometry = applied.geometry;
  const witness = geometry?.witness;
  if (
    geometry === undefined ||
    witness === undefined ||
    witness.transaction !== applied.transaction ||
    witness.sessionGeneration !== applied.sessionGeneration ||
    witness.sceneRevision !== applied.sceneRevision ||
    witness.rootEpoch !== applied.rootEpoch ||
    witness.columns !== applied.columns ||
    witness.rows !== applied.rows
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark modal geometry is missing a witness matching its applied commit",
    );
  }
  const modalNodeId = String(modalNode);
  const modalPlacements = geometry.placements.filter(
    (placement) => placement.node === modalNodeId && !placement.isOverlay,
  );
  if (modalPlacements.length !== 1) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark modal target ${modalNodeId} did not publish one retained placement`,
    );
  }
  const modalPlacement = modalPlacements[0];
  if (modalPlacement === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark modal target ${modalNodeId} did not publish retained geometry`,
    );
  }
  const modalScope = Object.freeze({
    generation: canonicalNativeIdentity(
      modalPlacement.generation,
      "native benchmark modal placement generation",
    ),
    nativeNode: canonicalNativeIdentity(
      modalPlacement.nativeNode,
      "native benchmark modal placement native node",
    ),
    node: canonicalNativeIdentity(modalPlacement.node, "native benchmark modal placement node"),
  });
  const hitRegions = geometry.hitRegions;
  const modalRegions = hitRegions?.filter((region) => region.target.node === modalNodeId) ?? [];
  if (hitRegions === undefined || modalRegions.length === 0) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark modal target ${modalNodeId} did not publish matching hit regions`,
    );
  }
  validateNativeModalRegionTargets(modalRegions, modalScope);
  const existingScopes = [
    modalPlacement.modalScope,
    ...modalRegions.map((region) => region.modalScope),
  ];
  const hasScope = existingScopes.some((scope) => scope !== undefined);
  if (hasScope && existingScopes.some((scope) => scope === undefined)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark modal geometry published partial modal scopes",
    );
  }
  validateNativeModalScopes(existingScopes, modalScope);
  if (hasScope) return applied;
  return Object.freeze({
    ...applied,
    geometry: Object.freeze({
      ...geometry,
      hitRegions: Object.freeze(
        hitRegions.map((region) =>
          region.target.node === modalNodeId ? Object.freeze({ ...region, modalScope }) : region,
        ),
      ),
      placements: Object.freeze(
        geometry.placements.map((placement) =>
          placement.node === modalNodeId && !placement.isOverlay
            ? Object.freeze({ ...placement, modalScope })
            : placement,
        ),
      ),
    }),
  });
}

function sameNativeRect(left: NativeRect, right: NativeRect): boolean {
  return (
    left.column === right.column &&
    left.row === right.row &&
    left.width === right.width &&
    left.height === right.height
  );
}

function closeNativeBenchmarkInteraction(fixture: NativeBridgeFixture): void {
  fixture.bridge.close();
  void fixture.host.close();
}

function nativeW07GeometryEvidence(
  geometry: NativeInteractionGeometry,
  popover: NativeOverlay,
  modal: NativeOverlay,
): NativeW07GeometryEvidence {
  const popoverPlacement = geometry.placements.find(
    (placement) => placement.nativeNode === popover.id && placement.isOverlay,
  );
  const modalPlacement = geometry.placements.find(
    (placement) => placement.nativeNode === modal.id && placement.isOverlay,
  );
  const scrollContainer = geometry.placements.find(
    (placement) => placement.nativeNode === "2" && !placement.isOverlay,
  );
  const popoverClipped = popoverPlacement?.clippedRect;
  const modalClipped = modalPlacement?.clippedRect;
  if (
    popoverPlacement === undefined ||
    modalPlacement === undefined ||
    popoverClipped === null ||
    popoverClipped === undefined ||
    modalClipped === null ||
    modalClipped === undefined ||
    scrollContainer === undefined
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 overlays or scroll geometry were not published",
    );
  }
  if (
    popoverClipped.column <= popoverPlacement.rect.column ||
    popoverClipped.width >= popoverPlacement.rect.width ||
    scrollContainer.scrollExtent.height <= scrollContainer.contentRect.height ||
    modalPlacement.zIndex <= popoverPlacement.zIndex
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 receipt did not prove clipping, scrolling, and overlay order",
    );
  }
  const overlap = nativeRectIntersection(popoverClipped, modalClipped);
  if (overlap === null) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 overlays did not overlap in their visible geometry",
    );
  }
  return {
    modalClipped,
    modalPlacement,
    overlap,
    popoverClipped,
    popoverPlacement,
    scrollContainer,
  };
}

function nativeW07FrameEvidence(
  applied: NativeAppliedCommit,
  baseline: NativeFrameSnapshot,
  geometry: NativeW07GeometryEvidence,
): NativeW07FrameEvidence {
  const frame = nativeFrameEvidence(applied);
  const hitRegions = applied.geometry?.hitRegions;
  if (hitRegions === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 frame did not publish hit geometry witnesses",
    );
  }
  const popoverRegion = hitRegions.find(
    (region) =>
      region.target.node === "1" &&
      region.owner.node === "1" &&
      region.clipRect !== undefined &&
      region.clipRect !== null &&
      sameNativeRect(region.clipRect, geometry.popoverClipped) &&
      sameNativeRect(region.rect, geometry.popoverPlacement.rect),
  );
  const modalRegion = hitRegions.find(
    (region) =>
      region.target.node === "4" &&
      region.owner.node === "4" &&
      region.clipRect !== undefined &&
      region.clipRect !== null &&
      sameNativeRect(region.clipRect, geometry.modalClipped) &&
      sameNativeRect(region.rect, geometry.modalPlacement.rect),
  );
  return Object.freeze({
    frame,
    modal: nativeOverlayFrameEvidence(
      frame,
      baseline,
      geometry.modalPlacement,
      geometry.modalClipped,
      modalRegion,
      "👨",
      { column: 30, row: 9, text: "underlay" },
    ),
    popover: nativeOverlayFrameEvidence(
      frame,
      baseline,
      geometry.popoverPlacement,
      geometry.popoverClipped,
      popoverRegion,
      "界",
      { column: 0, row: 3, text: "content-4" },
    ),
  });
}

type NativeW07ModalRoute = Readonly<{
  readonly escape: NativeInputRecord;
  readonly escapeReceipt: InputInteractionReceipt;
  readonly focusReceipt: InputInteractionReceipt;
  readonly modalPointerReceipt: InputInteractionReceipt;
  readonly navigation: NativeW07Interaction["navigation"];
}>;

function nativeW07ModalRoute(
  fixture: NativeBridgeFixture,
  focus: NativeInputRecord,
  modalPointer: NativeInputRecord,
  modalRelease: NativeInputRecord,
  escape: NativeInputRecord,
): NativeW07ModalRoute {
  const closedInitialModal = fixture.focus.popModal();
  if (!closedInitialModal.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 initial modal focus pop failed: ${closedInitialModal.error.remedy}`,
    );
  }
  const before = fixture.focus.state.focusedNodeId;
  const focusReceipt = dispatchNativeInputRecord(fixture.bridge, focus);
  if (focusReceipt.targetId !== before) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 focus receipt did not come from the shared focus manager",
    );
  }
  const pushed = fixture.focus.pushModal("modal", before);
  if (!pushed.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 modal focus push failed: ${pushed.error.remedy}`,
    );
  }
  const moved = fixture.focus.move("next");
  if (!moved.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 modal focus navigation failed: ${moved.error.remedy}`,
    );
  }
  const after = fixture.focus.state.focusedNodeId;
  const activeScopeId = fixture.focus.state.activeScopeId;
  const contained = fixture.focus.allowsNode(4n) && !fixture.focus.allowsNode(1n);
  if (activeScopeId !== "modal" || after !== 4n || !contained) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 modal focus navigation did not enter the modal scope",
    );
  }
  const modalPointerReceipt = dispatchNativeInputRecord(fixture.bridge, modalPointer);
  if (modalPointerReceipt.targetId !== 4n) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 modal pointer receipt escaped the active modal scope",
    );
  }
  dispatchNativeInputRecord(fixture.bridge, modalRelease);
  const escapeReceipt = dispatchNativeInputRecord(fixture.bridge, escape);
  if (
    escape.event.type !== "key" ||
    escape.event.key.toLowerCase() !== "escape" ||
    escapeReceipt.targetId !== 4n ||
    !escapeReceipt.handled ||
    fixture.focus.state.activeScopeId !== "root"
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 Escape did not dismiss the active modal scope",
    );
  }
  const restored = fixture.focus.state.focusedNodeId;
  return Object.freeze({
    escape,
    escapeReceipt,
    focusReceipt,
    modalPointerReceipt,
    navigation: Object.freeze({ activeScopeId, after, before, contained, restored }),
  });
}

function nativeW07InputEvidence(
  session: NativeSessionHandle,
  fixture: NativeBridgeFixture,
  applied: NativeWorkloadCommit,
  evidence: NativeW07GeometryEvidence,
  measure: NativePhase,
): {
  readonly focus: NativeInputRecord;
  readonly focusReceipt: InputInteractionReceipt;
  readonly input: readonly NativeInputDrain[];
  readonly escape: NativeInputRecord;
  readonly escapeReceipt: InputInteractionReceipt;
  readonly modalPointer: NativeInputRecord;
  readonly modalPointerReceipt: InputInteractionReceipt;
  readonly navigation: Readonly<{
    readonly activeScopeId: string;
    readonly after: bigint | null;
    readonly before: bigint | null;
    readonly contained: boolean;
    readonly restored: bigint | null;
  }>;
  readonly popoverPointer: NativeInputRecord;
  readonly popoverPointerReceipt: InputInteractionReceipt;
} {
  const [overlapColumn, overlapRow] = nativeRectCenter(evidence.overlap);
  const firstInput = measure("native-input", () =>
    nativeInput(
      session,
      nativeInputBytesWithRelease(overlapColumn, overlapRow),
      applied.applied.transaction,
    ),
  );
  const focus = nativeInputRecord(firstInput, "focus");
  const modalPointer = nativeInputRecord(firstInput, "mouse");
  const modalRelease = nativeInputRecord(firstInput, "mouse", "release");
  if (
    focus.event.type !== "focus" ||
    !focus.event.focused ||
    modalPointer.event.type !== "mouse" ||
    modalPointer.target?.node !== "4"
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 modal receipt did not win the overlapping pointer route",
    );
  }
  const escapeInput = measure("native-input", () =>
    nativeInput(session, nativeEscapeBytes(), applied.applied.transaction),
  );
  const escape = nativeInputRecord(escapeInput, "key");
  const modalRoute = nativeW07ModalRoute(fixture, focus, modalPointer, modalRelease, escape);
  const [popoverColumn, popoverRow] = nativeRectCenter(evidence.popoverClipped);
  const secondInput = measure("native-input", () =>
    nativeInput(
      session,
      nativePointerBytesWithRelease(popoverColumn, popoverRow),
      applied.applied.transaction,
    ),
  );
  const popoverPointer = nativeInputRecord(secondInput, "mouse");
  const popoverRelease = nativeInputRecord(secondInput, "mouse", "release");
  if (popoverPointer.target?.node !== "1") {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 clipped popover receipt did not route to its owner",
    );
  }
  const popoverPointerReceipt = dispatchNativeInputRecord(fixture.bridge, popoverPointer);
  if (popoverPointerReceipt.targetId !== 1n) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 popover pointer receipt did not route through the shared host",
    );
  }
  dispatchNativeInputRecord(fixture.bridge, popoverRelease);
  return Object.freeze({
    focus,
    focusReceipt: modalRoute.focusReceipt,
    escape: modalRoute.escape,
    escapeReceipt: modalRoute.escapeReceipt,
    input: Object.freeze([firstInput, escapeInput, secondInput]),
    modalPointer,
    modalPointerReceipt: modalRoute.modalPointerReceipt,
    navigation: modalRoute.navigation,
    popoverPointer,
    popoverPointerReceipt,
  });
}

export function runNativeW07Interaction(
  nowMicros: () => number,
  measure: NativePhase,
  commit: NativeW07Commit,
): NativeW07Interaction {
  const popover: NativeOverlay = Object.freeze({
    clipToOwner: true,
    height: 12,
    id: "100",
    owner: "1",
    width: 36,
    x: -4,
    y: 2,
    zIndex: 4,
  });
  const modal: NativeOverlay = Object.freeze({
    clipToOwner: false,
    height: 10,
    id: "101",
    owner: "4",
    width: 40,
    x: 30,
    y: 8,
    zIndex: 8,
  });
  const baselineSession = createNativeSession({ headless: true });
  let baseline: NativeWorkloadCommit;
  try {
    baseline = commit(baselineSession, []);
  } finally {
    baselineSession.dispose();
  }
  const baselineFrame = nativeFrameEvidence(baseline.applied);
  const session = createNativeSession({ headless: true });
  try {
    const applied = commit(session, [modal, popover]);
    const scopedApplied = Object.freeze({
      ...applied,
      applied: bindNativeBenchmarkModalScope(applied.applied, 4),
    });
    const geometry = nativeInteractionGeometry(scopedApplied);
    const evidence = nativeW07GeometryEvidence(geometry, popover, modal);
    const frameEvidence = nativeW07FrameEvidence(scopedApplied.applied, baselineFrame, evidence);
    const fixture = createNativeBenchmarkInteractionBridge(
      scopedApplied.applied,
      [1, 2, 3, 4],
      [1, 2],
      4,
      [4],
    );
    try {
      const routed = nativeW07InputEvidence(session, fixture, scopedApplied, evidence, measure);
      return Object.freeze({
        commit: scopedApplied,
        escape: routed.escape,
        escapeReceipt: routed.escapeReceipt,
        focus: routed.focus,
        focusReceipt: routed.focusReceipt,
        frame: frameEvidence.frame,
        frameEvidence,
        input: routed.input,
        modalPlacement: evidence.modalPlacement,
        modalPointer: routed.modalPointer,
        modalPointerReceipt: routed.modalPointerReceipt,
        navigation: routed.navigation,
        popoverPlacement: evidence.popoverPlacement,
        popoverPointer: routed.popoverPointer,
        popoverPointerReceipt: routed.popoverPointerReceipt,
        scrollContainer: evidence.scrollContainer,
      });
    } finally {
      closeNativeBenchmarkInteraction(fixture);
    }
  } finally {
    session.dispose();
  }
}
