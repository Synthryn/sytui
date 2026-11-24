import { patchedPositions, rewrittenPositions } from "../runtime/array-patch.ts";
import { geometryHasModalScope } from "./native-modal-presence.ts";
import { incrementalIndex } from "./incremental-index.ts";
import { RecentMemo } from "./recent-memo.ts";
import type { FocusDirection, FocusScopeDefinition } from "../core/interaction-focus.ts";
import type { InteractionError, InteractionResult } from "../core/interaction-shared.ts";
import type { InteractionRect, VisualLayer } from "../core/interaction-pointer.ts";
import { nativeRect, safeInteger } from "./native-interaction-hit-projection.ts";
import { carryRegionPairs, regionsReadingArtifacts } from "./native-region-pairs.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import type { SemanticEventTarget } from "./event-decoder.ts";
import type { NativeFrameSnapshot, NativeInteractionGeometry } from "./native.ts";
import {
  artifactOwnerMatches,
  artifactTarget,
  validateNativeModalGeometry,
  validateNativeModalGeometryDelta,
} from "./native-modal-scope.ts";
import { success, failure } from "../runtime/result.ts";

const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_NATIVE_EVIDENCE_RECORDS = 65_536;

/** A generation-checked node identity emitted by the native geometry layer. */
export type NativeInteractionTarget = SemanticEventTarget;

/** Native geometry for one semantic target. TS still supplies interaction state. */
export interface NativeInteractionHitRegion {
  readonly target: NativeInteractionTarget;
  readonly owner: NativeInteractionTarget;
  readonly rect: InteractionRect;
  readonly clipRect?: InteractionRect | null;
  readonly ownerSpan?: InteractionRect | null;
  readonly scrollOffset?: Readonly<{ readonly column: number; readonly row: number }>;
  readonly layer?: VisualLayer;
  readonly paintOrder?: number;
  readonly visible?: boolean;
  readonly pointerEvents?: "auto" | "none";
  readonly disabled?: boolean;
  readonly roundedMask?: {
    readonly bounds: InteractionRect;
    readonly depth: number;
    readonly shapeGeneration: string;
    readonly data: Uint8Array;
  } | null;
}

/** One directional candidate reported by native focus geometry. */
export interface NativeInteractionFocusCandidate {
  readonly source: NativeInteractionTarget;
  readonly direction: FocusDirection;
  readonly target: NativeInteractionTarget;
}

/**
 * Commit witness emitted only after the native session accepts a frame.
 * Geometry is kept separate from semantic target identity so input events
 * cannot manufacture the evidence used to authorize a route.
 */
export interface NativeCommitEvidence {
  readonly acknowledged: true;
  readonly transaction: string;
  readonly sessionGeneration: bigint | string;
  readonly sceneRevision: bigint | string;
  readonly rootEpoch: bigint | string;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly geometry?: NativeInteractionGeometry;
  readonly nativeFrame?: NativeFrameSnapshot;
}

/** Native commit watermark captured when terminal bytes are admitted. */
export interface NativeInputAdmission {
  readonly sequence: string;
  /** Native-issued identifier for the physical feed that produced this event. */
  readonly admissionId?: string;
  readonly transaction: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
}

/**
 * Evidence returned by native layout and hit-test code for one TS scene.
 * Native data supplies geometry and generation witnesses only; semantic
 * targets, modal policy, command bindings, and event routing remain TS-owned.
 */
export interface NativeInteractionEvidence {
  readonly sessionGeneration: bigint | string;
  readonly sceneRevision: bigint | string;
  readonly targets: readonly NativeInteractionTarget[];
  readonly commit: NativeCommitEvidence;
  readonly hitRegions?: readonly NativeInteractionHitRegion[];
  readonly focusCandidates?: readonly NativeInteractionFocusCandidate[];
}

export interface NativeIdentityIndex {
  readonly byNode: ReadonlyMap<string, NativeInteractionTarget>;
  readonly sceneRevision: string;
  readonly commit: NativeCommitEvidence;
}

function canonicalUint64(value: bigint | string, label: string, allowZero = false): string {
  const parsed = typeof value === "bigint" ? value : parseDecimal(value);
  if (parsed === null || parsed < 0n || parsed > MAX_UINT64 || (!allowZero && parsed === 0n)) {
    throw new TypeError(`${label} must be a canonical unsigned 64-bit integer`);
  }
  return parsed.toString(10);
}

function canonicalTransaction(value: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) throw new TypeError("commit transaction must be decimal");
  const parsed = BigInt(value);
  if (parsed <= 0n || parsed > MAX_UINT64)
    throw new TypeError("commit transaction is out of range");
  return parsed.toString(10);
}

export function hasNativeModalGeometry(
  geometry: NativeInteractionEvidence["commit"]["geometry"],
): boolean {
  return (
    geometry?.placements.some(
      (placement) => placement.modalScope !== undefined && placement.modalScope !== null,
    ) === true ||
    geometry?.hitRegions?.some(
      (region) =>
        (region.modalScope !== undefined && region.modalScope !== null) || region.backdrop === true,
    ) === true
  );
}

interface ValidatedEvidence {
  readonly session: string;
  readonly artifactTargets: InputInteractionArtifactSnapshot["targets"];
  readonly artifactHitRegions: InputInteractionArtifactSnapshot["hitRegions"];
  readonly artifactFocusScopes: InputInteractionArtifactSnapshot["focusScopes"];
  readonly targets: NativeInteractionEvidence["targets"];
  readonly hitRegions: NativeInteractionEvidence["hitRegions"];
  readonly focusCandidates: NativeInteractionEvidence["focusCandidates"];
  readonly placements: NativeInteractionGeometry["placements"] | undefined;
  readonly geometryHitRegions: NativeInteractionGeometry["hitRegions"] | undefined;
  readonly byNode: ReadonlyMap<string, NativeInteractionTarget>;
  /** The geometry held no modal scope, so a commit that replaced a few entries need not recheck all. */
  readonly noModalScope: boolean;
}

// A text-only commit republishes the same target, hit-region and focus arrays against the same
// semantic arrays, which already passed; only the commit scalars are checked again.
const recentValidations = new RecentMemo<ValidatedEvidence>(4);

function validateCommitEvidence(
  evidence: NativeInteractionEvidence,
  expectedSession: string,
): InteractionResult<NativeCommitEvidence> {
  try {
    const commit = evidence.commit;
    if (commit === undefined || !commit.acknowledged)
      return targetError(
        "interaction.native.evidence.commit",
        "an acknowledged native commit",
        "missing native commit acknowledgement",
      );
    const transaction = canonicalTransaction(commit.transaction);
    const session = canonicalUint64(commit.sessionGeneration, "commit.sessionGeneration");
    const sceneRevision = canonicalUint64(commit.sceneRevision, "commit.sceneRevision", true);
    const rootEpoch = canonicalUint64(commit.rootEpoch, "commit.rootEpoch", true);
    if (
      session !== expectedSession ||
      session !== canonicalUint64(evidence.sessionGeneration, "evidence.sessionGeneration")
    )
      return targetError(
        "interaction.native.evidence.commit",
        `commit session generation ${expectedSession}`,
        session,
      );
    if (sceneRevision !== canonicalUint64(evidence.sceneRevision, "evidence.sceneRevision", true))
      return targetError(
        "interaction.native.evidence.commit",
        "commit scene revision matching evidence",
        sceneRevision,
      );
    const columns = safeInteger(commit.viewport.columns, "commit.viewport.columns");
    const rows = safeInteger(commit.viewport.rows, "commit.viewport.rows");
    if (columns <= 0 || rows <= 0)
      return targetError(
        "interaction.native.evidence.commit",
        "positive committed native viewport dimensions",
        `${columns}x${rows}`,
      );
    const witness = commit.geometry?.witness;
    const hasModalScope = geometryHasModalScope(commit.geometry);
    if (hasModalScope && witness === undefined) {
      return targetError(
        "interaction.native.evidence.commit",
        "a transaction-bound witness for modal geometry",
        "missing geometry witness",
      );
    }
    if (
      witness !== undefined &&
      (witness.transaction !== transaction ||
        witness.sessionGeneration !== session ||
        witness.sceneRevision !== sceneRevision ||
        witness.rootEpoch !== rootEpoch ||
        witness.columns !== columns ||
        witness.rows !== rows)
    ) {
      return targetError(
        "interaction.native.evidence.commit",
        "native geometry witness matching the acknowledged commit",
        `${witness.transaction}/${witness.sceneRevision}/${witness.rootEpoch}`,
      );
    }
    return success(
      Object.freeze({
        acknowledged: true as const,
        transaction,
        sessionGeneration: session,
        sceneRevision,
        rootEpoch,
        viewport: Object.freeze({ columns, rows }),
        ...(commit.geometry === undefined ? {} : { geometry: commit.geometry }),
        ...(commit.nativeFrame === undefined ? {} : { nativeFrame: commit.nativeFrame }),
      }),
    );
  } catch (cause: unknown) {
    return targetError(
      "interaction.native.evidence.commit",
      "an acknowledged native commit with bounded geometry",
      cause instanceof Error ? cause.message : "malformed native commit evidence",
    );
  }
}

function parseDecimal(value: string): bigint | null {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) return null;
  return BigInt(value);
}

interface CheckedTarget {
  readonly target: NativeInteractionTarget;
  /** Decimal session and node, kept so a reused target is not converted again on every lookup. */
  readonly session: string;
  readonly node: string;
}

// Evidence targets are frozen and reused across commits, so one validation holds for every reuse.
const CHECKED_TARGETS = new WeakMap<NativeInteractionTarget, CheckedTarget>();

function nativeTarget(value: NativeInteractionTarget, label: string): CheckedTarget {
  const known = CHECKED_TARGETS.get(value);
  if (known !== undefined) return known;
  const session = canonicalUint64(value.session, `${label}.session`);
  const node = canonicalUint64(value.node, `${label}.node`);
  canonicalUint64(value.generation, `${label}.generation`);
  const checked = { target: Object.freeze({ ...value }), session, node };
  if (Object.isFrozen(value)) CHECKED_TARGETS.set(value, checked);
  return checked;
}

export function routeError(
  code: InteractionError["code"],
  operation: string,
  expected: string,
  received: string,
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

function identityKey(target: NativeInteractionTarget): string {
  return `${target.node.toString(10)}:${target.generation.toString(10)}`;
}

export function nodeKey(nodeId: bigint): string {
  return nodeId.toString(10);
}

type ArtifactRegion = InputInteractionArtifactSnapshot["hitRegions"][number];

// The first region of each target/owner pair, as `Array.find` would match it.
const artifactRegionsByPair = incrementalIndex(
  (region: ArtifactRegion) => `${region.targetId}/${region.ownerId}`,
  (region) => region,
  true,
);

export function matchingArtifactRegion(
  artifacts: InputInteractionArtifactSnapshot,
  target: NativeInteractionTarget,
  owner: NativeInteractionTarget,
): InputInteractionArtifactSnapshot["hitRegions"][number] | undefined {
  return artifactRegionsByPair(artifacts.hitRegions).get(`${target.node}/${owner.node}`);
}

export function targetError(
  operation: string,
  expected: string,
  received: string,
): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-target-invalid",
      operation,
      expected,
      received,
      "publish current native target evidence before routing the event",
    ),
  );
}

function evidenceLimit(operation: string, label: string, value: number): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-limit-exceeded",
      operation,
      `at most ${MAX_NATIVE_EVIDENCE_RECORDS} ${label}`,
      String(value),
      "publish bounded native geometry for one committed frame",
    ),
  );
}

/** Validate one native identity against the current evidence and TS scene. */
export function validateNativeTarget(
  target: NativeInteractionTarget | null,
  expectedSession: string,
  artifacts: InputInteractionArtifactSnapshot,
  index: NativeIdentityIndex,
  label = "event.target",
): InteractionResult<NativeInteractionTarget | null> {
  if (target === null) return success(null);
  try {
    const { target: checked, session, node } = nativeTarget(target, label);
    if (session !== expectedSession) {
      return targetError(
        "interaction.native.target",
        `session generation ${expectedSession}`,
        session,
      );
    }
    const known = index.byNode.get(node);
    // The witness of a reused target is the very object checked here.
    if (known === undefined || (known !== checked && identityKey(known) !== identityKey(checked))) {
      return targetError(
        "interaction.native.target",
        "the current node generation witness",
        identityKey(checked),
      );
    }
    if (artifactTarget(artifacts, node) === undefined) {
      return targetError(
        "interaction.native.target",
        "a target from the current TypeScript scene",
        node,
      );
    }
    return success(checked);
  } catch (cause: unknown) {
    return targetError(
      "interaction.native.target",
      "a positive canonical session, node, and generation",
      cause instanceof Error ? cause.message : "malformed native target",
    );
  }
}

function validateEvidenceTargets(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  expectedSession: string,
  sceneRevision: string,
  commit: NativeCommitEvidence,
): InteractionResult<NativeIdentityIndex> {
  const byNode = new Map<string, NativeInteractionTarget>();
  try {
    for (const candidate of evidence.targets) {
      const { target: checked, session, node: key } = nativeTarget(candidate, "evidence.target");
      if (byNode.has(key))
        return targetError("interaction.native.evidence", "one generation witness per node", key);
      if (session !== expectedSession) {
        return targetError(
          "interaction.native.evidence",
          `target session ${expectedSession}`,
          session,
        );
      }
      if (artifactTarget(artifacts, key) === undefined) {
        return targetError(
          "interaction.native.evidence",
          "targets from the current TypeScript scene",
          key,
        );
      }
      byNode.set(key, checked);
    }
    return success({ byNode, sceneRevision, commit });
  } catch (cause: unknown) {
    return targetError(
      "interaction.native.evidence.targets",
      "positive generation witnesses from the current TypeScript scene",
      cause instanceof Error ? cause.message : "malformed native target evidence",
    );
  }
}

const SHAPE_VALIDATED_HIT_REGIONS = new WeakSet<NativeInteractionHitRegion>();

/** The context-free checks of one hit region; a frozen region passes once. */
function validateHitRegionShape(region: NativeInteractionHitRegion): void {
  if (SHAPE_VALIDATED_HIT_REGIONS.has(region)) return;
  nativeRect(region.rect, "evidence.hit-region.rect");
  if (region.clipRect !== undefined && region.clipRect !== null)
    nativeRect(region.clipRect, "evidence.hit-region.clipRect");
  if (region.ownerSpan !== undefined && region.ownerSpan !== null)
    nativeRect(region.ownerSpan, "evidence.hit-region.ownerSpan");
  if (region.scrollOffset !== undefined) {
    safeInteger(region.scrollOffset.column, "evidence.hit-region.scrollOffset.column");
    safeInteger(region.scrollOffset.row, "evidence.hit-region.scrollOffset.row");
  }
  if (
    region.paintOrder !== undefined &&
    (!Number.isSafeInteger(region.paintOrder) || region.paintOrder < 0)
  )
    throw new TypeError("evidence.hit-region.paintOrder must be non-negative");
  if (region.visible !== undefined && typeof region.visible !== "boolean")
    throw new TypeError("evidence.hit-region.visible must be boolean");
  if (region.pointerEvents !== undefined && !["auto", "none"].includes(region.pointerEvents))
    throw new TypeError("evidence.hit-region.pointerEvents is invalid");
  if (region.disabled !== undefined && typeof region.disabled !== "boolean")
    throw new TypeError("evidence.hit-region.disabled must be boolean");
  validateNativeRoundedMask(region);
  if (Object.isFrozen(region)) SHAPE_VALIDATED_HIT_REGIONS.add(region);
}

/** The failure for a native region whose target/owner pair the artifact hit map does not hold. */
function outsideArtifactHitMap(
  artifacts: InputInteractionArtifactSnapshot,
  target: NativeInteractionTarget,
  owner: NativeInteractionTarget,
): InteractionResult<never> | null {
  if (
    matchingArtifactRegion(artifacts, target, owner) !== undefined ||
    (artifacts.hitRegions.length === 0 && artifactOwnerMatches(artifacts, target.node, owner.node))
  ) {
    return null;
  }
  return failure(
    routeError(
      "interaction-hit-test-invalid",
      "interaction.native.evidence.hit-region",
      "a target/owner pair from the current TypeScript hit map",
      `${nodeKey(target.node)}/${nodeKey(owner.node)}`,
      "derive native geometry from the committed TypeScript interaction targets",
    ),
  );
}

function validateHitRegion(
  artifacts: InputInteractionArtifactSnapshot,
  region: NativeInteractionHitRegion,
  expectedSession: string,
  index: NativeIdentityIndex,
): InteractionResult<boolean> {
  try {
    const target = validateNativeTarget(region.target, expectedSession, artifacts, index);
    if (!target.ok) return target;
    const owner = validateNativeTarget(region.owner, expectedSession, artifacts, index);
    if (!owner.ok) return owner;
    if (target.value === null || owner.value === null)
      return targetError(
        "interaction.native.evidence.hit-region",
        "generation-checked target and owner identities",
        "missing target or owner",
      );
    const outside = outsideArtifactHitMap(artifacts, target.value, owner.value);
    if (outside !== null) return outside;
    validateHitRegionShape(region);
    return success(true);
  } catch (cause: unknown) {
    return failure(
      routeError(
        "interaction-hit-test-invalid",
        "interaction.native.evidence.hit-region",
        "bounded native hit geometry",
        cause instanceof Error ? cause.message : "malformed native hit region",
        "rebuild native geometry from the current committed frame",
      ),
    );
  }
}

function validateNativeRoundedMask(region: NativeInteractionHitRegion): void {
  const mask = region.roundedMask;
  if (mask === undefined || mask === null) return;
  nativeRect(mask.bounds, "evidence.hit-region.roundedMask.bounds");
  if (!/^[1-9][0-9]*$/u.test(mask.shapeGeneration))
    throw new TypeError("evidence.hit-region.roundedMask.shapeGeneration is invalid");
  if (mask.data.length !== mask.bounds.width * mask.bounds.height)
    throw new TypeError("evidence.hit-region.roundedMask.data is stale");
  if (mask.data.some((coverage) => coverage !== 0 && coverage !== 255))
    throw new TypeError("evidence.hit-region.roundedMask.data is not binary");
  if (
    region.clipRect !== undefined &&
    region.clipRect !== null &&
    (region.clipRect.column !== mask.bounds.column ||
      region.clipRect.row !== mask.bounds.row ||
      region.clipRect.width !== mask.bounds.width ||
      region.clipRect.height !== mask.bounds.height)
  )
    throw new TypeError("evidence.hit-region.roundedMask.bounds are stale");
}

function isFocusDirection(value: unknown): value is FocusDirection {
  return value === "up" || value === "down" || value === "left" || value === "right";
}

const ARTIFACT_SCOPE_INDEXES = new WeakMap<
  readonly FocusScopeDefinition[],
  ReadonlyMap<bigint, string>
>();

function focusScopeFor(scopes: readonly FocusScopeDefinition[], nodeId: bigint): string | null {
  let index = ARTIFACT_SCOPE_INDEXES.get(scopes);
  if (index === undefined) {
    const byNode = new Map<bigint, string>();
    for (const scope of scopes) {
      for (const node of scope.nodeIds) {
        if (!byNode.has(node)) byNode.set(node, scope.id);
      }
    }
    index = byNode;
    ARTIFACT_SCOPE_INDEXES.set(scopes, index);
  }
  return index.get(nodeId) ?? null;
}

function validateFocusCandidate(
  artifacts: InputInteractionArtifactSnapshot,
  candidate: NativeInteractionFocusCandidate,
  expectedSession: string,
  index: NativeIdentityIndex,
): InteractionResult<boolean> {
  try {
    const source = validateNativeTarget(candidate.source, expectedSession, artifacts, index);
    if (!source.ok) return source;
    const target = validateNativeTarget(candidate.target, expectedSession, artifacts, index);
    if (!target.ok) return target;
    if (source.value === null || target.value === null)
      throw new TypeError("focus candidate identities are required");
    const sourceArtifact = artifactTarget(artifacts, nodeKey(source.value.node));
    const targetArtifact = artifactTarget(artifacts, nodeKey(target.value.node));
    if (
      sourceArtifact?.focusable !== true ||
      sourceArtifact.disabled ||
      targetArtifact?.focusable !== true ||
      targetArtifact.disabled
    ) {
      return failure(
        routeError(
          "interaction-focus-invalid",
          "interaction.native.evidence.focus",
          "enabled focusable TypeScript targets",
          `${nodeKey(source.value.node)} -> ${nodeKey(target.value.node)}`,
          "derive focus candidates from the committed semantic target state",
        ),
      );
    }
    if (!isFocusDirection(candidate.direction))
      throw new TypeError(`unsupported focus direction ${String(candidate.direction)}`);
    if (
      focusScopeFor(artifacts.focusScopes, source.value.node) !==
      focusScopeFor(artifacts.focusScopes, target.value.node)
    ) {
      return failure(
        routeError(
          "interaction-focus-invalid",
          "interaction.native.evidence.focus",
          "focus candidates in one TypeScript focus scope",
          `${nodeKey(source.value.node)} -> ${nodeKey(target.value.node)}`,
          "keep directional focus candidates within their semantic scope",
        ),
      );
    }
    return success(true);
  } catch (cause: unknown) {
    return failure(
      routeError(
        "interaction-focus-invalid",
        "interaction.native.evidence.focus",
        "bounded directional candidates from the current semantic scopes",
        cause instanceof Error ? cause.message : "malformed native focus candidate",
        "rebuild native focus evidence from the current committed frame",
      ),
    );
  }
}

/**
 * Target, modal, hit-region and focus checks; a repeat of the previous arrays is not rechecked.
 * Only hit-map membership reads the artifact hit regions, so a snapshot that differs from a checked
 * one in nothing else (the projected form of a frame's producer snapshot) rechecks just that.
 */
function validateEvidenceContents(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  expectedSession: string,
  sceneRevision: string,
  commit: NativeCommitEvidence,
): InteractionResult<NativeIdentityIndex> {
  const placements = evidence.commit.geometry?.placements;
  const geometryHitRegions = evidence.commit.geometry?.hitRegions;
  const elsewhere = (entry: ValidatedEvidence): boolean =>
    entry.session === expectedSession &&
    entry.artifactTargets === artifacts.targets &&
    entry.artifactFocusScopes === artifacts.focusScopes &&
    entry.targets === evidence.targets &&
    entry.hitRegions === evidence.hitRegions &&
    entry.focusCandidates === evidence.focusCandidates &&
    entry.placements === placements &&
    entry.geometryHitRegions === geometryHitRegions;
  const known =
    recentValidations.find(
      (entry) => entry.artifactHitRegions === artifacts.hitRegions && elsewhere(entry),
    ) ?? recentValidations.find(elsewhere);
  if (known !== undefined) {
    if (known.artifactHitRegions !== artifacts.hitRegions) {
      const regions = evidence.hitRegions ?? [];
      const reading = regionsReadingArtifacts(
        regions,
        known.artifactHitRegions,
        artifacts.hitRegions,
      );
      for (const region of reading === undefined ? regions : reading.map((at) => regions[at])) {
        if (region === undefined) continue;
        const outside = outsideArtifactHitMap(artifacts, region.target, region.owner);
        if (outside !== null) return outside;
      }
      recentValidations.remember({ ...known, artifactHitRegions: artifacts.hitRegions });
    }
    return success({ byNode: known.byNode, sceneRevision, commit });
  }
  const patched = validatePatchedEvidence(
    artifacts,
    evidence,
    expectedSession,
    sceneRevision,
    commit,
  );
  if (patched !== undefined) return patched;
  const targets = validateEvidenceTargets(
    artifacts,
    evidence,
    expectedSession,
    sceneRevision,
    commit,
  );
  if (!targets.ok) return targets;
  const modalGeometry = validateNativeModalGeometry(artifacts, evidence, targets.value);
  if (!modalGeometry.ok) return modalGeometry;
  for (const region of evidence.hitRegions ?? []) {
    const valid = validateHitRegion(artifacts, region, expectedSession, targets.value);
    if (!valid.ok) return valid;
  }
  const directional = new Set<string>();
  for (const candidate of evidence.focusCandidates ?? []) {
    const valid = validateFocusCandidate(artifacts, candidate, expectedSession, targets.value);
    if (!valid.ok) return valid;
    const key = `${candidate.source.node.toString(10)}:${candidate.direction}`;
    if (directional.has(key))
      return failure(
        routeError(
          "interaction-focus-invalid",
          "interaction.native.evidence.focus",
          "one directional candidate per source and direction",
          key,
          "deduplicate native focus candidates before publishing the frame",
        ),
      );
    directional.add(key);
  }
  recentValidations.remember({
    session: expectedSession,
    artifactTargets: artifacts.targets,
    artifactHitRegions: artifacts.hitRegions,
    artifactFocusScopes: artifacts.focusScopes,
    targets: evidence.targets,
    hitRegions: evidence.hitRegions,
    focusCandidates: evidence.focusCandidates,
    placements,
    geometryHitRegions,
    byNode: targets.value.byNode,
    noModalScope: modalGeometry.value,
  });
  return targets;
}

/**
 * The most replaced entries rechecked one by one before the whole evidence is checked again: a
 * screenful of placements that a scroll moved is still far fewer than a long document holds.
 */
const MAX_PATCHED_RECHECKS = 1024;

/**
 * Evidence that only replaced hit regions and placements of evidence that passed under the same
 * semantic arrays and witnesses (the commit that rewrote one node's text): the replaced entries
 * are rechecked alone. `undefined` when the evidence differs from any checked one in more.
 */
function validatePatchedEvidence(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  expectedSession: string,
  sceneRevision: string,
  commit: NativeCommitEvidence,
): InteractionResult<NativeIdentityIndex> | undefined {
  const geometry = evidence.commit.geometry;
  if (geometry === undefined) return undefined;
  for (const base of recentValidations.entries()) {
    if (
      !base.noModalScope ||
      base.session !== expectedSession ||
      base.artifactTargets !== artifacts.targets ||
      base.artifactFocusScopes !== artifacts.focusScopes ||
      base.targets !== evidence.targets ||
      base.focusCandidates !== evidence.focusCandidates ||
      base.placements === undefined ||
      base.hitRegions === undefined ||
      evidence.hitRegions === undefined
    ) {
      continue;
    }
    // A placement that only moved keeps its identity, scope and visibility: nothing to recheck.
    const placementPositions = rewrittenPositions(geometry.placements, base.placements);
    const geometryRegionPositions = replacedOrSame(geometry.hitRegions, base.geometryHitRegions);
    const replacedRegions = patchedPositions(evidence.hitRegions, base.hitRegions);
    if (replacedRegions !== undefined) carryRegionPairs(evidence.hitRegions, base.hitRegions);
    const reading = regionsReadingArtifacts(
      evidence.hitRegions,
      base.artifactHitRegions,
      artifacts.hitRegions,
    );
    if (
      placementPositions === undefined ||
      geometryRegionPositions === undefined ||
      replacedRegions === undefined ||
      reading === undefined
    ) {
      continue;
    }
    const regionPositions = [...new Set([...replacedRegions, ...reading])];
    if (
      placementPositions.length + geometryRegionPositions.length + regionPositions.length >
      MAX_PATCHED_RECHECKS
    ) {
      continue;
    }
    const index: NativeIdentityIndex = { byNode: base.byNode, sceneRevision, commit };
    const modal = validateNativeModalGeometryDelta(
      artifacts,
      geometry,
      index,
      placementPositions,
      geometryRegionPositions,
    );
    if (modal === undefined) continue;
    if (!modal.ok) return modal;
    for (const position of regionPositions) {
      const region = evidence.hitRegions?.[position];
      if (region === undefined) return undefined;
      const valid = validateHitRegion(artifacts, region, expectedSession, index);
      if (!valid.ok) return valid;
    }
    recentValidations.remember({
      ...base,
      artifactHitRegions: artifacts.hitRegions,
      hitRegions: evidence.hitRegions,
      placements: geometry.placements,
      geometryHitRegions: geometry.hitRegions,
    });
    return success(index);
  }
  return undefined;
}

/** The positions `next` replaced in `base`, `[]` when both are absent or the same array. */
function replacedOrSame(
  next: readonly object[] | undefined,
  base: readonly object[] | undefined,
): readonly number[] | undefined {
  if (next === undefined || base === undefined) return next === base ? [] : undefined;
  return patchedPositions(next, base);
}

/** Validate target witnesses and native geometry for one committed TS frame. */
export function validateNativeEvidence(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  expectedSession: string,
): InteractionResult<NativeIdentityIndex> {
  let session: string;
  let sceneRevision: string;
  try {
    session = canonicalUint64(evidence.sessionGeneration, "evidence.sessionGeneration");
    sceneRevision = canonicalUint64(evidence.sceneRevision, "evidence.sceneRevision", true);
  } catch (cause: unknown) {
    return targetError(
      "interaction.native.evidence",
      "canonical unsigned 64-bit session and scene revisions",
      cause instanceof Error ? cause.message : "malformed native evidence identity",
    );
  }
  if (session !== expectedSession || session !== artifacts.sessionGeneration)
    return targetError(
      "interaction.native.evidence",
      `session generation ${expectedSession}`,
      session,
    );
  if (sceneRevision !== artifacts.sceneRevision)
    return targetError(
      "interaction.native.evidence",
      `scene revision ${artifacts.sceneRevision}`,
      sceneRevision,
    );
  const commit = validateCommitEvidence(evidence, expectedSession);
  if (!commit.ok) return commit;
  if (evidence.targets.length > MAX_NATIVE_EVIDENCE_RECORDS)
    return evidenceLimit(
      "interaction.native.evidence",
      "target witnesses",
      evidence.targets.length,
    );
  if ((evidence.hitRegions?.length ?? 0) > MAX_NATIVE_EVIDENCE_RECORDS)
    return evidenceLimit(
      "interaction.native.evidence",
      "hit regions",
      evidence.hitRegions?.length ?? 0,
    );
  if ((evidence.focusCandidates?.length ?? 0) > MAX_NATIVE_EVIDENCE_RECORDS)
    return evidenceLimit(
      "interaction.native.evidence",
      "focus candidates",
      evidence.focusCandidates?.length ?? 0,
    );
  if (evidence.targets.length > artifacts.targets.length + artifacts.hitRegions.length + 1)
    return failure(
      routeError(
        "interaction-limit-exceeded",
        "interaction.native.evidence",
        "a bounded native target set",
        String(evidence.targets.length),
        "send one generation witness per current native target",
      ),
    );
  return validateEvidenceContents(
    artifacts,
    evidence,
    expectedSession,
    sceneRevision,
    commit.value,
  );
}

export function staleError(
  operation: string,
  expected: string,
  received: string,
): InteractionResult<never> {
  return failure(
    routeError(
      "interaction-target-invalid",
      operation,
      expected,
      received,
      "discard stale native evidence or input and wait for the next committed sequence",
    ),
  );
}
