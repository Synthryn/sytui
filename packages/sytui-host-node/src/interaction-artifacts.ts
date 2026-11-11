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
} from "@sytui/core";
import type { AccessibilitySnapshot, Uint64String } from "@sytui/spec";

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

export function validateArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  limits: InputInteractionArtifactLimits,
): InteractionResult<boolean> {
  try {
    const commands = new CommandRegistry({
      maxBindings: limits.maxBindings,
      maxCommands: limits.maxCommands,
    }).replace(artifacts.bindings);
    if (!commands.ok) return commands;
    const targets = new EventDispatcher({ maxTargets: limits.maxTargets }).replaceTargets(
      artifacts.targets,
    );
    if (!targets.ok) return targets;
    const rootScopeId = limits.rootScopeId ?? rootScopeIdFor(artifacts.focusScopes);
    const scopes = new FocusManager({
      maxScopes: limits.maxScopes,
      rootScopeId,
    }).replaceScopes(artifacts.focusScopes);
    if (!scopes.ok) return scopes;
    const hits = new HitTester({ maxRegions: limits.maxRegions }).replace(artifacts.hitRegions);
    if (!hits.ok) return hits;
    const lifecycle = validateLifecycleTargets(artifacts);
    if (!lifecycle.ok) return lifecycle;
    return validateArtifactReferences(artifacts);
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
  for (const region of artifacts.hitRegions) {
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
  return validateHitOwnership(artifacts.hitRegions, parents);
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
      liveUpdates: keyedArray("nodeId"),
      nodes: keyedArray("id"),
      textualProjection: keyedArray("nodeId"),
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
  if (typeof value !== "object" || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor
    ? (descriptor.value as unknown)
    : undefined;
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

/** An array whose items equal to the previous array's (matched by `key`, else by position) are reused. */
function keyedArray(key: string | null): SharedField {
  return (value, previous, seen) => {
    if (!Array.isArray(value) || !isUnknownArray(previous)) return deepCloneAndFreeze(value, seen);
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
      if (!found) chosen = deepCloneAndFreeze(item, seen);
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
  for (const key of keys) {
    const a = Object.getOwnPropertyDescriptor(left, key);
    const b = Object.getOwnPropertyDescriptor(right, key);
    if (a === undefined || b === undefined || !("value" in a) || !("value" in b)) return false;
    if (!sameArtifactData(a.value, b.value)) return false;
  }
  return true;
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
