import { CommandRegistry } from "../core/interaction-commands.ts";
import { EventDispatcher, type InteractionTarget } from "../core/interaction-events.ts";
import { FocusManager, type FocusScopeDefinition } from "../core/interaction-focus.ts";
import { HitTester, type HitRegion } from "../core/interaction-pointer.ts";
import {
  type CommandDefinition,
  type InteractionError,
  type InteractionResult,
} from "../core/interaction-shared.ts";
import type { AccessibilitySnapshot, Uint64String } from "../spec/index.ts";
import { DEEP_FROZEN } from "./interaction-artifact-sharing.ts";
import { success, failure } from "../runtime/result.ts";
import { isCanonicalUint64 } from "../runtime/guards.ts";
import { patchedPositions } from "../runtime/array-patch.ts";

/**
 * Host-neutral interaction metadata supplied with one native commit.
 *
 * Keeping this boundary structural is intentional: the host validates and
 * publishes semantic metadata, but it must not depend on a framework's scene
 * or visual-rendering representation.
 */
export interface InputInteractionArtifactSource {
  readonly accessibility: AccessibilitySnapshot;
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets?: readonly InputInteractionCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly hitRegions: readonly HitRegion[];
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
  readonly hitRegions: readonly HitRegion[];
}

export interface InputInteractionArtifactLimits {
  readonly maxCommands: number;
  readonly maxBindings: number;
  readonly maxTargets: number;
  readonly maxScopes: number;
  readonly maxRegions: number;
  readonly rootScopeId: string;
}

/**
 * A complete renderer interaction publication. The registries remain owned by
 * the host, while this immutable snapshot keeps one render's metadata tied to
 * its hit map and lets adapters publish a replacement in one operation.
 */
export interface InputInteractionArtifactSnapshot extends InputInteractionArtifacts {
  readonly accessibility: AccessibilitySnapshot;
  readonly bindings: readonly CommandDefinition[];
  /** Maps registry IDs back to the authored action when IDs are scoped. */
  readonly commandTargets?: readonly InputInteractionCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  /** Opaque per-element hooks retained outside serialized scene props. */
  readonly lifecycleTargets?: readonly InputInteractionLifecycleTarget[];
  readonly parents: readonly InputInteractionParent[];
  /** The scene revision rendered by the frame published with these artifacts. */
  readonly sceneRevision: Uint64String;
  /** The terminal UI session generation that owns this publication. */
  readonly sessionGeneration: Uint64String;
  readonly targets: readonly InteractionTarget[];
  /**
   * Internal: this publication changes nothing but the revision. It names the scene revision
   * of the snapshot it restamps; when the host committed exactly that snapshot it re-stamps it
   * instead of freezing, validating and reapplying a copy, and otherwise applies the full
   * snapshot. Only `sceneRevision` and `accessibility.revision` are read from it.
   */
  readonly unchanged?: Uint64String;
}

/**
 * A validated, not-yet-published render publication. Applications prepare a
 * complete interaction snapshot before writing its frame, then commit it only
 * after the terminal accepts that frame. The host rejects stale preparations.
 */
export interface InputInteractionArtifactPreparation {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly generation: number;
  readonly leaseToken?: symbol;
}

export interface InputInteractionParent {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}

/** Host-facing structural lifecycle hooks for one admitted interaction target. */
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

/** Adapt one semantic publication without rebuilding its interaction graph. */
export function createInputInteractionArtifactSnapshot(
  source: InputInteractionArtifactSource,
): InputInteractionArtifactSnapshot {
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
 * What one host already knows to be valid, so a later snapshot is only checked where it differs.
 * Everything is keyed by the identity of deeply frozen arrays and records, which can never change
 * once validated; an array or record not seen before is validated in full. A memo belongs to one
 * set of limits.
 */
export class ArtifactValidationMemo {
  readonly bindings = new WeakSet<object>();
  readonly targets = new WeakSet<object>();
  readonly scopes = new WeakMap<object, string>();
  readonly hitRegions = new WeakSet<object>();
  readonly topologies = new WeakMap<object, Topology>();
  /** Reference-checked array -> the `targets` array it was checked against. */
  readonly focusOrder = new WeakMap<object, object>();
  readonly focusScopes = new WeakMap<object, object>();
  readonly bindingTargets = new WeakMap<object, object>();
}

/** Target and parent lookups of one validated `targets`/`parents` pair, plus the hit regions checked against them. */
interface Topology {
  readonly parentRecords: readonly InputInteractionParent[];
  readonly targets: ReadonlyMap<string, InteractionTarget>;
  readonly parents: ReadonlyMap<string, bigint | null>;
  readonly checkedRegions: WeakSet<object>;
}

/**
 * Validate a complete snapshot. With a `memo`, arrays and hit regions the memo already holds are
 * skipped; the verdict is the same as without one.
 */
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
      new EventDispatcher({ maxTargets: limits.maxTargets }).replaceTargets(artifacts.targets),
    );
    if (!targets.ok) return targets;
    const rootScopeId = limits.rootScopeId ?? rootScopeIdFor(artifacts.focusScopes);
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

/** `validate()` unless `array` already passed it; a passing frozen array is remembered. */
function validatedOnce(
  known: WeakSet<object> | undefined,
  array: readonly unknown[],
  validate: () => InteractionResult<boolean>,
): InteractionResult<boolean> {
  if (known?.has(array) === true) return success(true);
  const result = validate();
  if (result.ok && known !== undefined && DEEP_FROZEN.has(array)) known.add(array);
  return result;
}

/** The last hit region array each validated-regions set covered whole: every region in it is known. */
const COVERED_REGIONS = new WeakMap<WeakSet<object>, readonly HitRegion[]>();

/**
 * Hit regions are independent of each other, so only those not validated before need the tester.
 * An array that replaced a few regions of the one the set last covered is told apart by position
 * instead of by a lookup per region.
 */
function validateHitRegions(
  regions: readonly HitRegion[],
  limits: InputInteractionArtifactLimits,
  known: WeakSet<object> | undefined,
): InteractionResult<boolean> {
  const tester = new HitTester({ maxRegions: limits.maxRegions });
  if (known === undefined || regions.length > limits.maxRegions) return tester.replace(regions);
  const covered = COVERED_REGIONS.get(known);
  const replaced = covered === undefined ? undefined : patchedPositions(regions, covered);
  const candidates = replaced === undefined ? regions : replaced.map((at) => regions[at]);
  const fresh = candidates.filter(
    (region): region is HitRegion => region !== undefined && !known.has(region),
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

/**
 * Whether `next` carries exactly the (deeply frozen, immutable) arrays `base` already passed
 * validation with, so only its revision and accessibility scalars need checking again.
 */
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
  const topology = topologyOf(artifacts, memo);
  if (!topology.ok) return topology;
  const { targets } = topology.value;

  if (memo?.focusOrder.get(artifacts.focusOrder) !== artifacts.targets) {
    const focusOrder = new Set<string>();
    for (const nodeId of artifacts.focusOrder) {
      const key = nodeId.toString(10);
      const target = targets.get(key);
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
        const target = targets.get(key);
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
        !targets.has(binding.targetId.toString(10))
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
  return validateHitReferences(artifacts.hitRegions, topology.value, memo !== undefined);
}

/** Hit regions must name admitted targets and owners; with `memoize`, regions that already passed against `topology` are skipped. */
function validateHitReferences(
  allRegions: readonly HitRegion[],
  topology: Topology,
  memoize: boolean,
): InteractionResult<boolean> {
  const { targets, parents, checkedRegions } = topology;
  const regions = memoize ? allRegions.filter((region) => !checkedRegions.has(region)) : allRegions;
  for (const region of regions) {
    if (!targets.has(region.targetId.toString(10)) || !targets.has(region.ownerId.toString(10))) {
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
  const owned = validateHitOwnership(regions, parents);
  if (owned.ok && memoize) {
    for (const region of regions) if (DEEP_FROZEN.has(region)) checkedRegions.add(region);
  }
  return owned;
}

/** Remember that a frozen `array` was checked against this snapshot's frozen `targets`. */
function rememberAgainstTargets(
  known: WeakMap<object, object> | undefined,
  array: object,
  artifacts: InputInteractionArtifactSnapshot,
): void {
  if (known !== undefined && DEEP_FROZEN.has(array) && DEEP_FROZEN.has(artifacts.targets)) {
    known.set(array, artifacts.targets);
  }
}

/** Lookups for `targets` and `parents`, checked as a pair once per frozen array pair. */
function topologyOf(
  artifacts: InputInteractionArtifactSnapshot,
  memo: ArtifactValidationMemo | undefined,
): InteractionResult<Topology> {
  const known = memo?.topologies.get(artifacts.targets);
  if (known !== undefined && known.parentRecords === artifacts.parents) return success(known);
  const targets = new Map<string, InteractionTarget>();
  for (const target of artifacts.targets) {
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
    targets.set(target.nodeId.toString(10), target);
  }

  const parents = new Map<string, bigint | null>();
  for (const parent of artifacts.parents) {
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
    const childKey = parent.childId.toString(10);
    if (!targets.has(childKey) || parents.has(childKey)) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["one parent record for every admitted target"],
          [childKey],
          "emit parent metadata once for each target in the scene",
        ),
      );
    }
    const target = targets.get(childKey);
    const targetParent = target?.parentId ?? null;
    if (parent.parentId !== targetParent) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["parent metadata matching each target parentId"],
          [childKey],
          "derive target and parent registries from the same scene",
        ),
      );
    }
    parents.set(childKey, parent.parentId);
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
  const topology: Topology = {
    parentRecords: artifacts.parents,
    targets,
    parents,
    checkedRegions: new WeakSet(),
  };
  if (
    memo !== undefined &&
    DEEP_FROZEN.has(artifacts.targets) &&
    DEEP_FROZEN.has(artifacts.parents)
  ) {
    memo.topologies.set(artifacts.targets, topology);
  }
  return success(topology);
}

function validateHitOwnership(
  regions: readonly HitRegion[],
  parents: ReadonlyMap<string, bigint | null>,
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
  parents: ReadonlyMap<string, bigint | null>,
): boolean {
  const seen = new Set<string>();
  let current: bigint | null = targetId;
  while (current !== null) {
    const key = current.toString(10);
    if (current === ownerId) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    current = parents.get(key) ?? null;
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
