import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CommandDefinition,
  type FocusScopeDefinition,
  type HitRegion,
  type InteractionError,
  type InteractionResult,
  type InteractionTarget,
} from "../core/index.ts";
import {
  normalizeJsonValue,
  type AccessibilitySnapshot,
  type Uint64String,
} from "../spec/index.ts";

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
    commandTargets: source.commandTargets,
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

/** Hit regions are independent of each other, so only those not validated before need the tester. */
function validateHitRegions(
  regions: readonly HitRegion[],
  limits: InputInteractionArtifactLimits,
  known: WeakSet<object> | undefined,
): InteractionResult<boolean> {
  const tester = new HitTester({ maxRegions: limits.maxRegions });
  if (known === undefined || regions.length > limits.maxRegions) return tester.replace(regions);
  const fresh = regions.filter((region) => !known.has(region));
  const result = fresh.length === regions.length ? tester.replace(regions) : tester.replace(fresh);
  if (result.ok) {
    for (const region of fresh) if (DEEP_FROZEN.has(region)) known.add(region);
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

/** Arrays of the snapshot and the field whose value identifies an item across publications. */
const ARTIFACT_FIELDS: Readonly<Record<string, SharedField>> = {
  accessibility: shareObject(
    Object.freeze({
      liveUpdates: keyedArray("nodeId", adoptFrozenJson),
      nodes: keyedArray("id", adoptFrozenJson),
      textualProjection: keyedArray("nodeId", adoptFrozenJson),
    }),
  ),
  bindings: keyedArray("id"),
  commandTargets: keyedArray("commandId"),
  focusOrder: keyedArray(null),
  focusScopes: keyedArray("id"),
  hitRegions: keyedArray(null),
  lifecycleTargets: (value, previous) =>
    isUnknownArray(value) && isUnknownArray(previous) && sameArtifactData(value, previous)
      ? previous
      : freezeLifecycleTargets(value),
  parents: keyedArray("childId"),
  targets: keyedArray("nodeId"),
};

/**
 * An immutable copy of `artifacts` that reuses `base` (the previously frozen publication) by
 * identity wherever the data is equal, so unchanged items, arrays and accessibility records are
 * neither copied nor re-validated. Everything else is validated and frozen as before.
 */
export function freezeArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  base?: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  const seen = new WeakMap<object, object>();
  if (typeof artifacts !== "object" || artifacts === null || DEEP_FROZEN.has(artifacts)) {
    return deepCloneAndFreeze(artifacts, seen);
  }
  return freezeShared(artifacts, base, ARTIFACT_FIELDS, seen);
}

type SharedField = (value: unknown, previous: unknown, seen: WeakMap<object, object>) => unknown;

function ownValue(value: unknown, key: string): unknown {
  const data = typeof value === "object" && value !== null ? ownData(value, false, key) : ABSENT;
  return data === ABSENT ? undefined : data;
}

function freezeShared<Value extends object>(
  value: Value,
  previous: unknown,
  fields: Readonly<Record<string, SharedField>>,
  seen: WeakMap<object, object>,
): Value;
function freezeShared(
  value: object,
  previous: unknown,
  fields: Readonly<Record<string, SharedField>>,
  seen: WeakMap<object, object>,
): object {
  const clone: Record<string, unknown> = {};
  seen.set(value, clone);
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    Object.defineProperty(clone, key, {
      configurable: false,
      enumerable: descriptor.enumerable,
      value:
        field === undefined
          ? deepCloneAndFreeze(descriptor.value, seen)
          : field(descriptor.value, ownValue(previous, key), seen),
      writable: false,
    });
  }
  DEEP_FROZEN.add(clone);
  return Object.freeze(clone);
}

function shareObject(fields: Readonly<Record<string, SharedField>>): SharedField {
  return (value, previous, seen) =>
    value === previous || typeof value !== "object" || value === null || Array.isArray(value)
      ? deepCloneAndFreeze(value, seen)
      : freezeShared(value, previous, fields, seen);
}

/**
 * `value` itself when it is already deeply frozen JSON, as the accessibility projection of
 * the core layer produces it (the schema normalizer vouches for that by returning its input), else
 * a frozen deep copy. Anything that is not such JSON, including untrusted input, is copied.
 */
function adoptFrozenJson<Value>(value: Value, seen: WeakMap<object, object>): Value {
  if (
    typeof value === "object" &&
    value !== null &&
    Object.isFrozen(value) &&
    !DEEP_FROZEN.has(value)
  ) {
    const normalized = normalizeJsonValue(value);
    if (normalized.ok && normalized.value === value) {
      DEEP_FROZEN.add(value);
      return value;
    }
  }
  return deepCloneAndFreeze(value, seen);
}

/** An array whose items equal to the previous array's (matched by `key`, else by position) are reused. */
function keyedArray(
  key: string | null,
  copy: (value: unknown, seen: WeakMap<object, object>) => unknown = deepCloneAndFreeze,
): SharedField {
  return (value, previous, seen) => {
    if (!Array.isArray(value) || !isUnknownArray(previous)) return copy(value, seen);
    const items = value as readonly unknown[];
    let byKey: Map<unknown, unknown> | undefined;
    let identical = items.length === previous.length;
    const shared = items.map((item, index) => {
      let chosen: unknown;
      let found = sameArtifactData(item, previous[index]);
      if (found) chosen = previous[index];
      else if (key !== null) {
        byKey ??= new Map(previous.map((entry) => [ownValue(entry, key), entry]));
        const candidate = byKey.get(ownValue(item, key));
        found = candidate !== undefined && sameArtifactData(item, candidate);
        if (found) chosen = candidate;
      }
      if (!found) chosen = copy(item, seen);
      if (chosen !== previous[index]) identical = false;
      return chosen;
    });
    if (identical) return previous;
    DEEP_FROZEN.add(shared);
    return Object.freeze(shared);
  };
}

/** Frozen hit regions for `next`: the already frozen `previous` when nothing moved, else a fresh deep copy. */
export function freezeHitRegions<Regions extends readonly unknown[]>(
  next: Regions,
  previous: Regions,
): Regions {
  return sameArtifactData(next, previous)
    ? previous
    : deepCloneAndFreeze(next, new WeakMap<object, object>());
}

export function sameArtifactData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  const leftData = DEEP_FROZEN.has(left);
  const rightData = DEEP_FROZEN.has(right);
  for (const key of keys) {
    const a = ownData(left, leftData, key);
    const b = ownData(right, rightData, key);
    if (a === ABSENT || b === ABSENT || !sameArtifactData(a, b)) return false;
  }
  return true;
}

const ABSENT = Symbol("absent");
/** `key`'s own data value or ABSENT; deep-frozen (vouched) objects skip the descriptor allocation. */
function ownData(object: object, vouched: boolean, key: string): unknown {
  if (vouched) return Object.hasOwn(object, key) ? Reflect.get(object, key) : ABSENT;
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor !== undefined && "value" in descriptor ? (descriptor.value as unknown) : ABSENT;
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

const DEEP_FROZEN = new WeakSet<object>();

function deepCloneAndFreeze<Value>(value: Value, seen: WeakMap<object, object>): Value;
function deepCloneAndFreeze(value: unknown, seen: WeakMap<object, object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  // Outputs of this function are deeply frozen and never change again: reuse, don't re-copy.
  if (DEEP_FROZEN.has(value)) return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;

  if (Array.isArray(value)) {
    const clone: unknown[] = [];
    seen.set(value, clone);
    for (const item of value as readonly unknown[]) {
      clone.push(deepCloneAndFreeze(item, seen));
    }
    DEEP_FROZEN.add(clone);
    return Object.freeze(clone);
  }

  const clone: Record<string, unknown> = {};
  seen.set(value, clone);
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    Object.defineProperty(clone, key, {
      configurable: false,
      enumerable: descriptor.enumerable,
      value: deepCloneAndFreeze(descriptor.value, seen),
      writable: false,
    });
  }
  DEEP_FROZEN.add(clone);
  return Object.freeze(clone);
}

function freezeLifecycleTargets(value: unknown): unknown {
  if (!isUnknownArray(value)) return value;
  return Object.freeze(
    value.map((entry) => {
      if (entry === null || typeof entry !== "object") return entry;
      const clone: Record<string, unknown> = {};
      for (const key of Object.keys(entry)) {
        const descriptor = Object.getOwnPropertyDescriptor(entry, key);
        if (descriptor !== undefined && "value" in descriptor) clone[key] = descriptor.value;
      }
      const metadata = Object.getOwnPropertyDescriptor(entry, "metadata");
      clone.metadata = metadata !== undefined && "value" in metadata ? metadata.value : undefined;
      return Object.freeze(clone);
    }),
  );
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function isCanonicalUint64(value: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/u.test(value) && BigInt(value) <= 18_446_744_073_709_551_615n;
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
