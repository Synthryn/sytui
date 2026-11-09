import type {
  FocusDirection,
  FocusScopeDefinition,
  InteractionError,
  InteractionRect,
  InteractionResult,
  VisualLayer,
} from "@sytui/core";
import { sameArtifactData } from "./interaction-artifacts.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-host.ts";
import type { SemanticEventTarget } from "./event-decoder.ts";
import type { NativeFrameSnapshot, NativeInteractionGeometry } from "./native.ts";
import { scrollRevealableNodeIds } from "./native-interaction-reveal.ts";
import {
  artifactOwnerMatches,
  artifactTarget,
  projectNativeModalFocusScopes,
  validateNativeModalGeometry,
} from "./native-modal-scope.ts";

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
    const hasModalScope =
      commit.geometry?.placements.some(
        (placement) => placement.modalScope !== undefined && placement.modalScope !== null,
      ) === true ||
      commit.geometry?.hitRegions?.some(
        (region) => region.modalScope !== undefined && region.modalScope !== null,
      ) === true;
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
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function safeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) throw new TypeError(`${label} must be a safe integer`);
  return value;
}

function nonNegativeDimension(value: number, label: string): number {
  const normalized = safeInteger(value, label);
  if (normalized < 0) throw new TypeError(`${label} must be non-negative`);
  return normalized;
}

function nativeRect(value: InteractionRect, label: string): InteractionRect {
  return Object.freeze({
    column: safeInteger(value.column, `${label}.column`),
    row: safeInteger(value.row, `${label}.row`),
    width: nonNegativeDimension(value.width, `${label}.width`),
    height: nonNegativeDimension(value.height, `${label}.height`),
  });
}

function nativeTarget(value: NativeInteractionTarget, label: string): NativeInteractionTarget {
  canonicalUint64(value.session, `${label}.session`);
  canonicalUint64(value.node, `${label}.node`);
  canonicalUint64(value.generation, `${label}.generation`);
  return Object.freeze({ ...value });
}

function routeError(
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

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function identityKey(target: NativeInteractionTarget): string {
  return `${target.node.toString(10)}:${target.generation.toString(10)}`;
}

function nodeKey(nodeId: bigint): string {
  return nodeId.toString(10);
}

type ArtifactRegion = InputInteractionArtifactSnapshot["hitRegions"][number];

const ARTIFACT_REGION_INDEXES = new WeakMap<
  InputInteractionArtifactSnapshot["hitRegions"],
  ReadonlyMap<bigint, ReadonlyMap<bigint, ArtifactRegion>>
>();

function matchingArtifactRegion(
  artifacts: InputInteractionArtifactSnapshot,
  target: NativeInteractionTarget,
  owner: NativeInteractionTarget,
): InputInteractionArtifactSnapshot["hitRegions"][number] | undefined {
  let index = ARTIFACT_REGION_INDEXES.get(artifacts.hitRegions);
  if (index === undefined) {
    const byTarget = new Map<bigint, Map<bigint, ArtifactRegion>>();
    for (const region of artifacts.hitRegions) {
      let byOwner = byTarget.get(region.targetId);
      if (byOwner === undefined) {
        byOwner = new Map();
        byTarget.set(region.targetId, byOwner);
      }
      // Match Array.find's first record when a target/owner has several regions.
      if (!byOwner.has(region.ownerId)) byOwner.set(region.ownerId, region);
    }
    index = byTarget;
    ARTIFACT_REGION_INDEXES.set(artifacts.hitRegions, index);
  }
  return index.get(target.node)?.get(owner.node);
}

function targetError(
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
    const checked = nativeTarget(target, label);
    if (checked.session.toString(10) !== expectedSession) {
      return targetError(
        "interaction.native.target",
        `session generation ${expectedSession}`,
        checked.session.toString(10),
      );
    }
    const known = index.byNode.get(nodeKey(checked.node));
    if (known === undefined || identityKey(known) !== identityKey(checked)) {
      return targetError(
        "interaction.native.target",
        "the current node generation witness",
        identityKey(checked),
      );
    }
    if (artifactTarget(artifacts, nodeKey(checked.node)) === undefined) {
      return targetError(
        "interaction.native.target",
        "a target from the current TypeScript scene",
        nodeKey(checked.node),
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
      const checked = nativeTarget(candidate, "evidence.target");
      const key = nodeKey(checked.node);
      if (byNode.has(key))
        return targetError("interaction.native.evidence", "one generation witness per node", key);
      if (checked.session.toString(10) !== expectedSession) {
        return targetError(
          "interaction.native.evidence",
          `target session ${expectedSession}`,
          checked.session.toString(10),
        );
      }
      if (artifactTarget(artifacts, nodeKey(checked.node)) === undefined) {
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
    if (
      matchingArtifactRegion(artifacts, target.value, owner.value) === undefined &&
      (artifacts.hitRegions.length > 0 ||
        !artifactOwnerMatches(artifacts, target.value.node, owner.value.node))
    ) {
      return failure(
        routeError(
          "interaction-hit-test-invalid",
          "interaction.native.evidence.hit-region",
          "a target/owner pair from the current TypeScript hit map",
          `${nodeKey(target.value.node)}/${nodeKey(owner.value.node)}`,
          "derive native geometry from the committed TypeScript interaction targets",
        ),
      );
    }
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
  const targets = validateEvidenceTargets(
    artifacts,
    evidence,
    expectedSession,
    sceneRevision,
    commit.value,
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
  return targets;
}

/** Project only native geometry into a TS artifact; semantic policy stays intact. */
export function projectNativeEvidence(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
  expectedSession: string,
  index: NativeIdentityIndex,
): InputInteractionArtifactSnapshot {
  const nativeRegions = evidence.hitRegions;
  const projectedTargets = projectNativeTargets(artifacts, evidence);
  const { enabledTargetIds, targets } = projectedTargets;
  const hitRegions =
    nativeRegions === undefined
      ? artifacts.hitRegions
      : nativeRegions.map((region) => {
          const targetWitness = index.byNode.get(nodeKey(region.target.node));
          const ownerWitness = index.byNode.get(nodeKey(region.owner.node));
          if (targetWitness === undefined || ownerWitness === undefined)
            throw new Error("native hit region references an unregistered target");
          const original = matchingArtifactRegion(artifacts, targetWitness, ownerWitness);
          const targetArtifact = artifactTarget(artifacts, nodeKey(targetWitness.node));
          if (targetArtifact === undefined) {
            throw new Error("native hit region target is not in the semantic target map");
          }
          const derived =
            original ??
            Object.freeze({
              targetId: targetWitness.node,
              ownerId: ownerWitness.node,
              rect: nativeRect(region.rect, "evidence.hit-region.rect"),
              layer: targetArtifact.layer,
              paintOrder: region.paintOrder ?? 0,
              visible: region.visible ?? targetArtifact.visible,
              pointerEvents: targetArtifact.pointerEvents,
              disabled: targetArtifact.disabled,
            });
          const projected = Object.freeze({
            ...derived,
            rect: nativeRect(region.rect, "evidence.hit-region.rect"),
            ...(region.clipRect === undefined
              ? {}
              : {
                  clipRect:
                    region.clipRect === null
                      ? null
                      : nativeRect(region.clipRect, "evidence.hit-region.clipRect"),
                }),
            ...(region.ownerSpan === undefined
              ? {}
              : {
                  ownerSpan:
                    region.ownerSpan === null
                      ? null
                      : nativeRect(region.ownerSpan, "evidence.hit-region.ownerSpan"),
                }),
            ...(region.scrollOffset === undefined
              ? {}
              : { scrollOffset: Object.freeze({ ...region.scrollOffset }) }),
            ...(region.paintOrder === undefined ? {} : { paintOrder: region.paintOrder }),
            ...(region.visible === undefined ? {} : { visible: region.visible }),
          });
          // An unchanged region keeps the published (already frozen) record.
          return original !== undefined && sameArtifactData(original, projected)
            ? original
            : projected;
        });
  const directional = new Map<string, bigint>();
  for (const candidate of evidence.focusCandidates ?? []) {
    directional.set(
      `${candidate.source.node.toString(10)}:${candidate.direction}`,
      candidate.target.node,
    );
  }
  const projectedFocusScopes = artifacts.focusScopes.map((scope) => {
    const values: Record<string, bigint> = {};
    for (const [key, target] of Object.entries(scope.directional ?? {})) {
      const source = key.slice(0, key.lastIndexOf(":"));
      if (enabledTargetIds.has(source) && enabledTargetIds.has(target.toString(10))) {
        values[key] = target;
      }
    }
    for (const [key, target] of directional) {
      const source = key.slice(0, key.lastIndexOf(":"));
      if (enabledTargetIds.has(source) && enabledTargetIds.has(target.toString(10))) {
        values[key] = target;
      }
    }
    return Object.freeze({
      ...scope,
      nodeIds: Object.freeze(
        scope.nodeIds.filter((nodeId) => enabledTargetIds.has(nodeId.toString(10))),
      ),
      ...(Object.keys(values).length === 0 ? {} : { directional: Object.freeze(values) }),
    });
  });
  const focusScopes =
    evidence.commit.geometry === undefined
      ? Object.freeze(projectedFocusScopes)
      : projectNativeModalFocusScopes(projectedFocusScopes, targets, evidence.commit.geometry);
  // Unchanged parts keep the published objects so a steady scene republishes in O(parts).
  return Object.freeze({
    ...artifacts,
    targets: sharedIfSame(targets, artifacts.targets),
    focusOrder: sharedIfSame(
      Object.freeze(
        artifacts.focusOrder.filter((nodeId) => enabledTargetIds.has(nodeId.toString(10))),
      ),
      artifacts.focusOrder,
    ),
    hitRegions: sharedIfSame(Object.freeze(hitRegions), artifacts.hitRegions),
    focusScopes: sharedIfSame(Object.freeze(focusScopes), artifacts.focusScopes),
    sessionGeneration: expectedSession,
  });
}

function sharedIfSame<Value extends readonly unknown[]>(next: Value, previous: Value): Value {
  return sameArtifactData(next, previous) ? previous : next;
}

function projectNativeTargets(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeInteractionEvidence,
): {
  readonly enabledTargetIds: ReadonlySet<string>;
  readonly targets: readonly InputInteractionArtifactSnapshot["targets"][number][];
} {
  const placements = new Map(
    evidence.commit.geometry?.placements.map((placement) => [placement.node, placement]) ?? [],
  );
  const revealable = scrollRevealableNodeIds(placements);
  const targets = Object.freeze(
    artifacts.targets.map((target) => {
      const placement = placements.get(target.nodeId.toString(10));
      if (placement === undefined) {
        return placements.size > 0 && (target.focusable || target.visible)
          ? Object.freeze({ ...target, focusable: false, visible: false })
          : target;
      }
      // A node a scroll owner merely clipped stays focusable: focusing it reveals it.
      if (revealable.has(target.nodeId.toString(10))) {
        return target.visible ? target : Object.freeze({ ...target, visible: true });
      }
      const focusable = target.focusable && placement.visible;
      return focusable === target.focusable && placement.visible === target.visible
        ? target
        : Object.freeze({ ...target, focusable, visible: placement.visible });
    }),
  );
  const enabledTargetIds = new Set(
    targets
      .filter((target) => target.focusable && !target.disabled && target.visible)
      .map((target) => target.nodeId.toString(10)),
  );
  return Object.freeze({ enabledTargetIds, targets });
}
