import { CommandRegistry } from "../core/interaction-commands.ts";
import { EventDispatcher, type InteractionTarget } from "../core/interaction-events.ts";
import { FocusManager, type FocusScopeDefinition } from "../core/interaction-focus.ts";
import { HitTester, type HitRegion, type HitRegionRecord } from "../core/interaction-pointer.ts";
import {
  type CommandDefinition,
  type InteractionError,
  type InteractionResult,
} from "../core/interaction-shared.ts";
import type { AccessibilitySnapshot, Uint64String } from "../spec/index.ts";
import { DEEP_FROZEN } from "../core/interaction-prepared-private.ts";
import { validateTargetReplacement } from "../core/interaction-reconciliation.ts";
import { success, failure } from "../runtime/result.ts";
import { isCanonicalUint64 } from "../runtime/guards.ts";
import type { AbsoluteArtifactSnapshot } from "./absolute-artifacts.ts";
import type { CommitPlaces } from "./commit-places.ts";
import { incrementalIndex } from "../runtime/incremental-index.ts";
import { departures, listEdit } from "../runtime/list-edit.ts";

/** Metadata of one native commit, deliberately independent of any scene or rendering representation. */
export interface InputInteractionArtifactSource {
  readonly accessibility: AccessibilitySnapshot;
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets?: readonly InputInteractionCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly hitRegions: readonly HitRegionRecord[];
  /** Opaque per-element hooks retained outside serialized scene props. */
  readonly lifecycleTargets?: readonly InputInteractionLifecycleTarget[];
  readonly parents: readonly InputInteractionParent[];
  readonly sceneRevision: Uint64String;
  readonly sessionGeneration: Uint64String;
  readonly targets: readonly InteractionTarget[];
}

/** Maps a registered command back to the authored semantic action. */
export interface InputInteractionCommandTarget {
  readonly commandId: string;
  readonly semanticCommandId: string;
  readonly actionId: bigint;
  readonly nodeId: bigint;
}

export interface InputInteractionArtifacts {
  readonly hitRegions: readonly HitRegionRecord[];
  /**
   * Internal: where the placements stood in the commit these regions were derived from, for those
   * that name one in place of rectangles. A scroll changes this alone.
   */
  readonly places?: CommitPlaces;
}

export interface InputInteractionArtifactLimits {
  readonly maxCommands: number;
  readonly maxBindings: number;
  readonly maxTargets: number;
  readonly maxScopes: number;
  readonly maxRegions: number;
  readonly rootScopeId: string;
}

/** One render's metadata tied to its hit map, so adapters publish a replacement in one operation. */
export interface InputInteractionArtifactSnapshot extends InputInteractionArtifacts {
  readonly accessibility: AccessibilitySnapshot;
  readonly bindings: readonly CommandDefinition[];
  /** Maps registry IDs back to the authored action when IDs are scoped. */
  readonly commandTargets?: readonly InputInteractionCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly lifecycleTargets?: readonly InputInteractionLifecycleTarget[];
  readonly parents: readonly InputInteractionParent[];
  readonly sceneRevision: Uint64String;
  readonly sessionGeneration: Uint64String;
  readonly targets: readonly InteractionTarget[];
  /**
   * Internal: only the revision changed. Names the scene revision this publication restamps; if the
   * host committed exactly that snapshot, only `sceneRevision` and `accessibility.revision` are read.
   */
  readonly unchanged?: Uint64String;
}

/** Prepared before the frame is written, committed only once the terminal accepts it. */
export interface InputInteractionArtifactPreparation {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly generation: number;
  readonly leaseToken?: symbol;
}

export interface InputInteractionParent {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}

export interface InputInteractionLifecycleMetadata {
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onPointerEnter?: () => void;
  readonly onPointerLeave?: () => void;
  readonly subscribe?: (listener: () => void) => () => void;
  readonly dispose?: () => void;
}

export interface InputInteractionLifecycleTarget {
  readonly nodeId: bigint;
  readonly metadata: InputInteractionLifecycleMetadata;
}

/** A snapshot of `source`, whose hit regions say themselves where they are. */
export function createInputInteractionArtifactSnapshot(
  source: InputInteractionArtifactSource & { readonly hitRegions: readonly HitRegion[] },
): AbsoluteArtifactSnapshot {
  return Object.freeze({
    accessibility: source.accessibility,
    bindings: source.bindings,
    ...(source.commandTargets === undefined ? {} : { commandTargets: source.commandTargets }),
    focusOrder: source.focusOrder,
    focusScopes: source.focusScopes,
    hitRegions: source.hitRegions,
    ...(source.lifecycleTargets === undefined ? {} : { lifecycleTargets: source.lifecycleTargets }),
    parents: source.parents,
    sceneRevision: source.sceneRevision,
    sessionGeneration: source.sessionGeneration,
    targets: source.targets,
  });
}

export function createArtifactPreparation(
  artifacts: InputInteractionArtifactSnapshot,
  generation: number,
  leaseToken: symbol | undefined,
): InputInteractionArtifactPreparation {
  return Object.freeze({
    artifacts,
    generation,
    ...(leaseToken === undefined ? {} : { leaseToken }),
  });
}

export function isCompleteArtifactSnapshot(
  artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
): artifacts is InputInteractionArtifactSnapshot {
  return (
    "accessibility" in artifacts &&
    "bindings" in artifacts &&
    "focusOrder" in artifacts &&
    "focusScopes" in artifacts &&
    "parents" in artifacts &&
    "targets" in artifacts
  );
}

/**
 * What one host already validated, keyed by the identity of deeply frozen (so immutable) arrays and
 * records. A memo belongs to one set of limits.
 */
export class ArtifactValidationMemo {
  readonly bindings = new WeakSet<object>();
  readonly targets = new WeakSet<object>();
  readonly scopes = new WeakMap<object, string>();
  readonly hitRegions = new WeakSet<object>();
  /** Checked `targets` array -> the `parents` array it was checked with. */
  readonly topologies = new WeakMap<object, readonly InputInteractionParent[]>();
  /** The pair checked last: the next one mostly differs from it in a few records. */
  lastTopology: Topology | undefined;
  /** The regions, if any, whose targets and owners were checked last, and in which tree. */
  lastHitReferences: (Topology & { readonly regions: readonly HitRegionRecord[] }) | undefined;
  /** Reference-checked array -> the `targets` array it was checked against. */
  readonly focusOrder = new WeakMap<object, object>();
  readonly focusScopes = new WeakMap<object, object>();
  readonly bindingTargets = new WeakMap<object, object>();
}

interface Topology {
  readonly targets: readonly InteractionTarget[];
  readonly parents: readonly InputInteractionParent[];
}

const nodeOf = (target: InteractionTarget): bigint => target.nodeId;
const childOf = (parent: InputInteractionParent): bigint => parent.childId;
const frozenTargetsByNode = incrementalIndex(nodeOf, (target) => target, false);
const frozenParentsByChild = incrementalIndex(childOf, (parent) => parent.parentId, false);

// An index is kept for an array, so one that can still change gets its own each time.
const targetsByNode = (
  targets: readonly InteractionTarget[],
): ReadonlyMap<bigint, InteractionTarget> =>
  DEEP_FROZEN.has(targets)
    ? frozenTargetsByNode(targets)
    : new Map(targets.map((target) => [target.nodeId, target]));
const parentsByChild = (
  parents: readonly InputInteractionParent[],
): ReadonlyMap<bigint, bigint | null> =>
  DEEP_FROZEN.has(parents)
    ? frozenParentsByChild(parents)
    : new Map(parents.map((parent) => [parent.childId, parent.parentId]));

/** A `memo` only skips work: the verdict is the same as without one. */
export function validateArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  limits: InputInteractionArtifactLimits,
  memo?: ArtifactValidationMemo,
): InteractionResult<boolean> {
  try {
    const commands = validatedOnce(memo?.bindings, artifacts.bindings, () =>
      new CommandRegistry({
        maxBindings: limits.maxBindings,
        maxCommands: limits.maxCommands,
      }).replace(artifacts.bindings),
    );
    if (!commands.ok) return commands;
    const targets = validatedOnce(memo?.targets, artifacts.targets, () =>
      validateTargetReplacement(
        artifacts.targets,
        new EventDispatcher({ maxTargets: limits.maxTargets }).limits.maxTargets,
      ),
    );
    if (!targets.ok) return targets;
    const rootScopeId = limits.rootScopeId;
    const scopes =
      memo?.scopes.get(artifacts.focusScopes) === rootScopeId
        ? success(true)
        : new FocusManager({ maxScopes: limits.maxScopes, rootScopeId }).replaceScopes(
            artifacts.focusScopes,
          );
    if (!scopes.ok) return scopes;
    if (memo !== undefined && DEEP_FROZEN.has(artifacts.focusScopes)) {
      memo.scopes.set(artifacts.focusScopes, rootScopeId);
    }
    const hits = validateHitRegions(artifacts.hitRegions, limits, memo?.hitRegions);
    if (!hits.ok) return hits;
    // Lifecycle entries hold caller-owned hook objects that stay mutable, so they are never memoized.
    const lifecycle = validateLifecycleTargets(artifacts);
    if (!lifecycle.ok) return lifecycle;
    return validateArtifactReferences(artifacts, memo);
  } catch (cause: unknown) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.validate",
        ["a structurally valid interaction artifact snapshot"],
        [cause instanceof Error ? "invalid artifact value" : "unknown artifact value"],
        "derive a complete artifact snapshot from one committed scene",
      ),
    );
  }
}

function validatedOnce(
  known: WeakSet<object> | undefined,
  array: readonly unknown[],
  validate: () => InteractionResult<unknown>,
): InteractionResult<boolean> {
  if (known?.has(array) === true) return success(true);
  const result = validate();
  if (!result.ok) return result;
  if (known !== undefined && DEEP_FROZEN.has(array)) known.add(array);
  return success(true);
}

/** The last hit region array each validated-regions set covered whole: every region in it is known. */
const COVERED_REGIONS = new WeakMap<WeakSet<object>, readonly HitRegionRecord[]>();

/**
 * Regions are independent, so only unvalidated ones reach the tester. An array patched from the last
 * covered one is diffed by position instead of by a lookup per region.
 */
function validateHitRegions(
  regions: readonly HitRegionRecord[],
  limits: InputInteractionArtifactLimits,
  known: WeakSet<object> | undefined,
): InteractionResult<boolean> {
  const tester = new HitTester({ maxRegions: limits.maxRegions });
  if (known === undefined || regions.length > limits.maxRegions) return tester.replace(regions);
  const covered = COVERED_REGIONS.get(known);
  const edit = covered === undefined ? undefined : listEdit(regions, covered);
  const candidates = edit?.fresh.map((at) => regions[at]) ?? regions;
  const fresh = candidates.filter(
    (region): region is HitRegionRecord => region !== undefined && !known.has(region),
  );
  const result = fresh.length === regions.length ? tester.replace(regions) : tester.replace(fresh);
  if (result.ok) {
    let remembered = true;
    for (const region of fresh) {
      if (DEEP_FROZEN.has(region)) known.add(region);
      else remembered = false;
    }
    if (remembered) COVERED_REGIONS.set(known, regions);
  }
  return result;
}

const SHARED_ARTIFACT_ARRAYS = [
  "bindings",
  "commandTargets",
  "focusOrder",
  "focusScopes",
  "hitRegions",
  "lifecycleTargets",
  "parents",
  "targets",
] as const;

/** `base` already passed with these exact arrays, so only revision and accessibility need checking. */
export function sharesValidatedArtifactArrays(
  next: InputInteractionArtifactSnapshot,
  base: InputInteractionArtifactSnapshot,
): boolean {
  return (
    next.sessionGeneration === base.sessionGeneration &&
    isCanonicalUint64(next.sceneRevision) &&
    next.accessibility.revision === next.sceneRevision &&
    next.accessibility.sessionGeneration === next.sessionGeneration &&
    SHARED_ARTIFACT_ARRAYS.every((key) => next[key] === base[key])
  );
}

export function rootScopeIdFor(scopes: readonly FocusScopeDefinition[]): string {
  return (
    scopes.find((scope) => scope.id === "root")?.id ??
    scopes.find((scope) => scope.parentId === undefined || scope.parentId === null)?.id ??
    "root"
  );
}

function validateArtifactReferences(
  artifacts: InputInteractionArtifactSnapshot,
  memo: ArtifactValidationMemo | undefined,
): InteractionResult<boolean> {
  if (!isCanonicalUint64(artifacts.sceneRevision)) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["a canonical scene revision"],
        [artifacts.sceneRevision],
        "derive the artifact identity from the rendered CellFrame",
      ),
    );
  }
  if (!isCanonicalUint64(artifacts.sessionGeneration)) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["a canonical session generation"],
        [artifacts.sessionGeneration],
        "derive the artifact identity from the rendered SceneSnapshot",
      ),
    );
  }
  if (artifacts.accessibility.revision !== artifacts.sceneRevision) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["accessibility and artifact scene revisions to match"],
        [artifacts.accessibility.revision, artifacts.sceneRevision],
        "derive all complete artifacts from one rendered scene revision",
      ),
    );
  }
  if (artifacts.accessibility.sessionGeneration !== artifacts.sessionGeneration) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["accessibility and artifact session generations to match"],
        [artifacts.accessibility.sessionGeneration, artifacts.sessionGeneration],
        "derive all complete artifacts from one terminal UI session",
      ),
    );
  }
  const topology = validateTopology(artifacts, memo);
  if (!topology.ok) return topology;
  const targets = targetsByNode(artifacts.targets);

  if (memo?.focusOrder.get(artifacts.focusOrder) !== artifacts.targets) {
    const focusOrder = new Set<string>();
    for (const nodeId of artifacts.focusOrder) {
      const key = nodeId.toString(10);
      const target = targets.get(nodeId);
      if (target === undefined || !target.focusable || target.disabled || focusOrder.has(key)) {
        return failure(
          artifactError(
            "interaction-focus-invalid",
            "interaction.artifacts.focus-order",
            ["unique enabled focusable targets"],
            [key],
            "derive focus order from enabled focusable targets",
          ),
        );
      }
      focusOrder.add(key);
    }
    rememberAgainstTargets(memo?.focusOrder, artifacts.focusOrder, artifacts);
  }
  if (memo?.focusScopes.get(artifacts.focusScopes) !== artifacts.targets) {
    for (const scope of artifacts.focusScopes) {
      for (const nodeId of scope.nodeIds) {
        const key = nodeId.toString(10);
        const target = targets.get(nodeId);
        if (target === undefined || !target.focusable || target.disabled) {
          return failure(
            artifactError(
              "interaction-focus-invalid",
              "interaction.artifacts.focus-scope",
              ["scope nodes that are enabled focusable targets"],
              [scope.id, key],
              "derive focus scopes from the target interaction state",
            ),
          );
        }
      }
    }
    rememberAgainstTargets(memo?.focusScopes, artifacts.focusScopes, artifacts);
  }
  if (memo?.bindingTargets.get(artifacts.bindings) !== artifacts.targets) {
    for (const binding of artifacts.bindings) {
      if (
        binding.targetId !== undefined &&
        binding.targetId !== null &&
        !targets.has(binding.targetId)
      ) {
        return failure(
          artifactError(
            "interaction-command-invalid",
            "interaction.artifacts.bindings",
            ["command target IDs admitted by the target registry"],
            [binding.id],
            "derive command bindings and targets from one scene revision",
          ),
        );
      }
    }
    rememberAgainstTargets(memo?.bindingTargets, artifacts.bindings, artifacts);
  }
  return validateHitReferences(artifacts, memo);
}

/** Checks that regions name targets and their ancestors; with a memo, only those that may not. */
function validateHitReferences(
  { hitRegions, targets, parents }: InputInteractionArtifactSnapshot,
  memo: ArtifactValidationMemo | undefined,
): InteractionResult<boolean> {
  // The producer's snapshot has none; the regions checked last are those of a projected one.
  if (hitRegions.length === 0) return success(true);
  const regions =
    memo?.lastHitReferences === undefined
      ? hitRegions
      : uncheckedRegions({ targets, parents }, hitRegions, memo.lastHitReferences);
  const byNode = targetsByNode(targets);
  for (const region of regions) {
    if (!byNode.has(region.targetId) || !byNode.has(region.ownerId)) {
      return failure(
        artifactError(
          "interaction-hit-test-invalid",
          "interaction.artifacts.hit-regions",
          ["hit targets and owners admitted by the target registry"],
          [region.targetId.toString(10), region.ownerId.toString(10)],
          "derive hit regions from the same target registry as input dispatch",
        ),
      );
    }
  }
  const owned = validateHitOwnership(regions, parentsByChild(parents));
  if (
    owned.ok &&
    memo !== undefined &&
    DEEP_FROZEN.has(hitRegions) &&
    DEEP_FROZEN.has(targets) &&
    DEEP_FROZEN.has(parents)
  ) {
    memo.lastHitReferences = { regions: hitRegions, targets, parents };
  }
  return owned;
}

/**
 * The regions that are new since `last` was checked, or name a node that went. All of them when a
 * node moved in the tree, since any region may be owned through it.
 */
function uncheckedRegions(
  topology: Topology,
  regions: readonly HitRegionRecord[],
  last: NonNullable<ArtifactValidationMemo["lastHitReferences"]>,
): readonly HitRegionRecord[] {
  const edit = listEdit(regions, last.regions);
  const moves = topologyDepartures(topology, last);
  if (edit === undefined || moves === undefined || moves.changed.length > 0) return regions;
  const fresh = edit.fresh.flatMap((position) => regions[position] ?? []);
  if (moves.gone.length === 0) return fresh;
  const gone = new Set(moves.gone);
  return [
    ...fresh,
    ...regions.filter(({ targetId, ownerId }) => gone.has(targetId) || gone.has(ownerId)),
  ];
}

/** The targets that left the tree since `last`, and those that changed their parent. */
function topologyDepartures(topology: Topology, last: Topology) {
  const edit = listEdit(topology.targets, last.targets);
  const byNode = targetsByNode(topology.targets);
  return (
    edit &&
    departures(
      last.targets,
      edit,
      nodeOf,
      (nodeId) => byNode.get(nodeId),
      (before, after) => (before.parentId ?? null) === (after.parentId ?? null),
    )
  );
}

function rememberAgainstTargets(
  known: WeakMap<object, object> | undefined,
  array: object,
  artifacts: InputInteractionArtifactSnapshot,
): void {
  if (known !== undefined && DEEP_FROZEN.has(array) && DEEP_FROZEN.has(artifacts.targets)) {
    known.set(array, artifacts.targets);
  }
}

/** Checks that every target has one parent record, which says what the target does. */
function validateTopology(
  { targets, parents }: InputInteractionArtifactSnapshot,
  memo: ArtifactValidationMemo | undefined,
): InteractionResult<boolean> {
  if (memo?.topologies.get(targets) === parents) return success(true);
  const topology = { targets, parents };
  const last = memo?.lastTopology;
  if (last === undefined || !keepsTopology(topology, last)) {
    const checked = checkTopology(topology);
    if (!checked.ok) return checked;
  }
  if (memo !== undefined && DEEP_FROZEN.has(targets) && DEEP_FROZEN.has(parents)) {
    memo.topologies.set(targets, parents);
    memo.lastTopology = topology;
  }
  return success(true);
}

/** Whether the few records that differ from `last`, which passed, leave targets and parents paired. */
function keepsTopology({ targets, parents }: Topology, last: Topology): boolean {
  const targetEdit = listEdit(targets, last.targets);
  const parentEdit = listEdit(parents, last.parents);
  if (targetEdit === undefined || parentEdit === undefined) return false;
  const byNode = targetsByNode(targets);
  const byChild = parentsByChild(parents);
  const isPaired = (nodeId: bigint): boolean => {
    const target = byNode.get(nodeId);
    return target === undefined
      ? !byChild.has(nodeId)
      : byChild.get(nodeId) === (target.parentId ?? null);
  };
  const named = [
    ...targetEdit.gone.map((position) => last.targets[position]?.nodeId),
    ...targetEdit.fresh.map((position) => targets[position]?.nodeId),
    ...parentEdit.gone.map((position) => last.parents[position]?.childId),
    ...parentEdit.fresh.map((position) => parents[position]?.childId),
  ];
  return (
    byNode.size === targets.length &&
    byChild.size === parents.length &&
    named.every((nodeId) => typeof nodeId === "bigint" && isPaired(nodeId))
  );
}

function checkTopology(topology: Topology): InteractionResult<boolean> {
  for (const target of topology.targets) {
    if (typeof target.nodeId !== "bigint") {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.targets",
          ["bigint target IDs"],
          ["non-bigint target ID"],
          "preserve semantic node IDs as bigint values",
        ),
      );
    }
  }
  const targets = targetsByNode(topology.targets);
  const parents = new Set<bigint>();
  for (const parent of topology.parents) {
    if (typeof parent.childId !== "bigint") {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["bigint child IDs"],
          ["non-bigint child ID"],
          "derive parent metadata from the same semantic target set",
        ),
      );
    }
    const target = targets.get(parent.childId);
    if (target === undefined || parents.has(parent.childId)) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["one parent record for every admitted target"],
          [parent.childId.toString(10)],
          "emit parent metadata once for each target in the scene",
        ),
      );
    }
    if (parent.parentId !== (target.parentId ?? null)) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["parent metadata matching each target parentId"],
          [parent.childId.toString(10)],
          "derive target and parent registries from the same scene",
        ),
      );
    }
    parents.add(parent.childId);
  }
  if (parents.size !== targets.size) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.parents",
        ["parent metadata for every target"],
        [String(parents.size), String(targets.size)],
        "emit a complete target ancestry with the artifact snapshot",
      ),
    );
  }
  return success(true);
}

function validateHitOwnership(
  regions: readonly HitRegionRecord[],
  parents: ReadonlyMap<bigint, bigint | null>,
): InteractionResult<boolean> {
  for (const region of regions) {
    if (isDeclaredOwner(region.targetId, region.ownerId, parents)) continue;
    return failure(
      artifactError(
        "interaction-hit-test-invalid",
        "interaction.artifacts.hit-regions",
        ["hit owners that are the target or one of its admitted ancestors"],
        [region.targetId.toString(10), region.ownerId.toString(10)],
        "derive each hit owner from the target parent ancestry",
      ),
    );
  }
  return success(true);
}

function isDeclaredOwner(
  targetId: bigint,
  ownerId: bigint,
  parents: ReadonlyMap<bigint, bigint | null>,
): boolean {
  const seen = new Set<bigint>();
  let current: bigint | null = targetId;
  while (current !== null) {
    if (current === ownerId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = parents.get(current) ?? null;
  }
  return false;
}

export function artifactError(
  code: InteractionError["code"],
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

function validateLifecycleTargets(
  artifacts: InputInteractionArtifactSnapshot,
): InteractionResult<boolean> {
  const lifecycleTargets = artifacts.lifecycleTargets;
  if (lifecycleTargets === undefined) return success(true);
  if (lifecycleTargets.length > artifacts.targets.length) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.lifecycle",
        ["at most one lifecycle target per interaction target"],
        [String(lifecycleTargets.length)],
        "retain lifecycle metadata only for admitted scene targets",
      ),
    );
  }
  const targets = new Set(artifacts.targets.map((target) => target.nodeId.toString(10)));
  const seen = new Set<string>();
  for (const entry of lifecycleTargets) {
    if (typeof entry.nodeId !== "bigint" || entry.nodeId < 0n) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.lifecycle",
          ["non-negative bigint lifecycle target IDs"],
          [String(entry.nodeId)],
          "derive lifecycle target IDs from the semantic target registry",
        ),
      );
    }
    const id = entry.nodeId.toString(10);
    if (!targets.has(id) || seen.has(id)) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.lifecycle",
          ["unique lifecycle metadata for admitted targets"],
          [id],
          "emit one lifecycle entry for each admitted target",
        ),
      );
    }
    seen.add(id);
    if (entry.metadata === null || typeof entry.metadata !== "object") {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.lifecycle",
          ["an opaque lifecycle metadata object"],
          [id],
          "retain lifecycle hooks outside serialized scene props",
        ),
      );
    }
    for (const name of [
      "onFocus",
      "onBlur",
      "onPointerEnter",
      "onPointerLeave",
      "subscribe",
      "dispose",
    ] as const) {
      const callback = entry.metadata[name];
      if (callback !== undefined && typeof callback !== "function") {
        return failure(
          artifactError(
            "interaction-target-invalid",
            "interaction.artifacts.lifecycle",
            [`a function-valued lifecycle ${name} hook`],
            [id],
            "retain only callable lifecycle hooks",
          ),
        );
      }
    }
  }
  return success(true);
}
