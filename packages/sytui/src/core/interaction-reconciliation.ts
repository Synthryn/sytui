import type { FocusScopeDefinition } from "./interaction-focus.ts";
import {
  decimalId,
  errorRecord,
  validIdentifier,
  type InteractionError,
  type InteractionResult,
} from "./interaction-shared.ts";
import type { InteractionTarget } from "./interaction-events.ts";
import { DEEP_FROZEN, replacementValidations } from "./interaction-prepared-private.ts";
import { incrementalIndex } from "../runtime/incremental-index.ts";
import { departures, listEdit, patchedArray } from "../runtime/list-edit.ts";
import { success, failure } from "../runtime/result.ts";

const PREPARED_TARGETS = new WeakMap<
  readonly InteractionTarget[],
  {
    readonly maxTargets: number;
    readonly checked: InteractionResult<readonly InteractionTarget[]>;
  }
>();

/**
 * The validated, frozen copy of `targets`. A deeply frozen array is validated once per limit: the
 * verdict depends on nothing else, so every dispatcher with that limit adopts the same copy.
 */
export function validateTargetReplacement(
  targets: readonly InteractionTarget[],
  maxTargets: number,
): InteractionResult<readonly InteractionTarget[]> {
  const prepared = PREPARED_TARGETS.get(targets);
  if (prepared?.maxTargets === maxTargets) return prepared.checked;
  replacementValidations.targets += 1;
  const checked =
    recheckedTargets(targets, maxTargets) ?? checkTargetReplacement(targets, maxTargets);
  if (checked.ok && DEEP_FROZEN.has(targets)) {
    PREPARED_TARGETS.set(targets, { maxTargets, checked });
    lastChecked = { targets, maxTargets, checked: checked.value };
  }
  return checked;
}

interface CheckedTargets {
  readonly targets: readonly InteractionTarget[];
  readonly maxTargets: number;
  readonly checked: readonly InteractionTarget[];
}

// The next frame's targets mostly are these: only what came, went or changed is checked then.
let lastChecked: CheckedTargets | undefined;

const targetsByNode = incrementalIndex(
  (target: InteractionTarget) => target.nodeId,
  (target) => target,
  true,
);

const normalizedTarget = (target: InteractionTarget): InteractionTarget =>
  Object.freeze({ ...target, parentId: target.parentId ?? null });

/**
 * `checkTargetReplacement` of deeply frozen targets that differ in a few from the last checked ones:
 * those that stay keep their place under parents that stay. `undefined` when one may not, or when
 * a new one is not valid, which the whole check then says.
 */
function recheckedTargets(
  targets: readonly InteractionTarget[],
  maxTargets: number,
): InteractionResult<readonly InteractionTarget[]> | undefined {
  const last = lastChecked;
  if (last?.maxTargets !== maxTargets || targets.length > maxTargets || !DEEP_FROZEN.has(targets)) {
    return undefined;
  }
  const edit = listEdit(targets, last.targets);
  const byNode = targetsByNode(targets);
  if (edit === undefined || byNode.size !== targets.length) return undefined;
  const { gone, changed } = departures(
    last.targets,
    edit,
    ({ nodeId }) => nodeId,
    (nodeId) => byNode.get(nodeId),
    (before, after) => (before.parentId ?? null) === (after.parentId ?? null),
  );
  const lost = new Set(gone);
  if (
    changed.length > 0 ||
    (lost.size > 0 && targets.some(({ parentId }) => parentId !== null && lost.has(parentId)))
  ) {
    return undefined;
  }
  const fresh = edit.fresh.flatMap((position) => targets[position] ?? []);
  const unrooted = new Set(fresh.map(({ nodeId }) => nodeId));
  for (const target of fresh) {
    if (target.nodeId < 0n) return undefined;
    // A chain is complete and acyclic once it reaches a target that is.
    const chain = new Set<bigint>();
    let at: InteractionTarget | undefined = target;
    while (at !== undefined && unrooted.has(at.nodeId)) {
      if (chain.has(at.nodeId)) return undefined;
      chain.add(at.nodeId);
      const parentId: bigint | null = at.parentId ?? null;
      if (parentId === null) break;
      at = byNode.get(parentId);
      if (at === undefined) return undefined;
    }
    for (const nodeId of chain) unrooted.delete(nodeId);
  }
  return success(patchedArray(last.checked, edit, fresh.map(normalizedTarget)));
}

function checkTargetReplacement(
  targets: readonly InteractionTarget[],
  maxTargets: number,
): InteractionResult<readonly InteractionTarget[]> {
  if (targets.length > maxTargets) {
    return failure(
      errorRecord(
        "interaction-limit-exceeded",
        "interaction.target.replace",
        [`at most ${maxTargets} targets`],
        [String(targets.length)],
        "virtualize or split the target set before replacing it",
      ),
    );
  }
  const checked: InteractionTarget[] = [];
  const byKey = new Map<string, InteractionTarget>();
  for (const target of targets) {
    const key = decimalId(target.nodeId);
    if (target.nodeId < 0n || byKey.has(key)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.replace",
          ["unique non-negative node IDs"],
          [key],
          "admit each semantic target once with a stable node ID",
        ),
      );
    }
    if (target.parentId !== null && target.parentId < 0n) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.replace",
          ["a null or non-negative parent ID"],
          [decimalId(target.parentId)],
          "connect targets to an admitted non-negative parent",
        ),
      );
    }
    const normalized = normalizedTarget(target);
    checked.push(normalized);
    byKey.set(key, normalized);
  }
  // A chain that reaches a target already walked to its root is complete and acyclic, so every
  // target is walked once, not once per descendant.
  const rooted = new Set<string>();
  const seen = new Set<string>();
  for (const target of checked) {
    seen.clear();
    let parentId = target.parentId;
    while (parentId !== null) {
      const parentKey = decimalId(parentId);
      if (rooted.has(parentKey)) break;
      if (seen.has(parentKey)) {
        return failure(
          errorRecord(
            "interaction-target-invalid",
            "interaction.target.replace",
            ["an acyclic target parent graph"],
            [parentKey],
            "repair the semantic parent chain before replacing targets",
          ),
        );
      }
      seen.add(parentKey);
      const parent = byKey.get(parentKey);
      if (parent === undefined) {
        return failure(
          errorRecord(
            "interaction-target-invalid",
            "interaction.target.replace",
            ["every parent in the target set"],
            [parentKey],
            "admit the complete target ancestry before replacing targets",
          ),
        );
      }
      parentId = parent.parentId;
    }
    for (const key of seen) rooted.add(key);
  }
  return success(Object.freeze(checked));
}

function normalizeFocusScope(
  scope: FocusScopeDefinition,
  maxNodeIds: number,
): InteractionResult<FocusScopeDefinition> {
  if (!validIdentifier(scope.id) || scope.nodeIds.length > maxNodeIds) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a valid scope ID and bounded focusable node list"],
        [scope.id, String(scope.nodeIds.length)],
        "replace scopes with bounded semantic focus data",
      ),
    );
  }
  const nodeIds = new Set<string>();
  for (const nodeId of scope.nodeIds) {
    const key = decimalId(nodeId);
    if (nodeId < 0n || nodeIds.has(key)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["unique non-negative focusable node IDs"],
          [scope.id, key],
          "list each focusable node once in semantic source order",
        ),
      );
    }
    nodeIds.add(key);
  }
  if (scope.parentId !== undefined && scope.parentId !== null && !validIdentifier(scope.parentId)) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a valid parent scope ID"],
        [scope.parentId],
        "connect a scope to an admitted parent or use null",
      ),
    );
  }
  if (scope.inert !== undefined && typeof scope.inert !== "boolean") {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["an optional boolean inert marker"],
        [String(scope.inert)],
        "mark only inactive scopes as inert",
      ),
    );
  }
  if (scope.invokerId !== undefined && scope.invokerId !== null && scope.invokerId < 0n) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a null or non-negative invoker node ID"],
        [decimalId(scope.invokerId)],
        "restore focus through a visible non-negative invoker",
      ),
    );
  }
  if (scope.directional !== undefined) {
    for (const [direction, nodeId] of Object.entries(scope.directional)) {
      if (nodeId < 0n || !nodeIds.has(decimalId(nodeId))) {
        return failure(
          errorRecord(
            "interaction-focus-invalid",
            "interaction.focus.scope.replace",
            [`direction ${direction} must target a node in its scope`],
            [scope.id, decimalId(nodeId)],
            "keep directional focus routes inside their declared scope",
          ),
        );
      }
    }
  }
  return success(
    Object.freeze({
      ...scope,
      nodeIds: Object.freeze([...scope.nodeIds]),
      ...(scope.directional === undefined
        ? {}
        : { directional: Object.freeze({ ...scope.directional }) }),
    }),
  );
}

export function validateFocusScopeReplacement(
  scopes: readonly FocusScopeDefinition[],
  rootScopeId: string,
  currentRoot: FocusScopeDefinition,
  maxNodeIds: number,
  maxScopes: number,
): InteractionResult<ReadonlyMap<string, FocusScopeDefinition>> {
  const checked = new Map<string, FocusScopeDefinition>();
  for (const scope of scopes) {
    if (checked.has(scope.id)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["unique scope IDs"],
          [scope.id],
          "replace each focus scope once per render",
        ),
      );
    }
    const normalized = normalizeFocusScope(scope, maxNodeIds);
    if (!normalized.ok) return normalized;
    checked.set(scope.id, normalized.value);
  }
  if (!checked.has(rootScopeId)) checked.set(rootScopeId, currentRoot);
  if (checked.size > maxScopes) {
    return failure(
      errorRecord(
        "interaction-limit-exceeded",
        "interaction.focus.scope.replace",
        [`at most ${maxScopes} scopes`],
        [String(checked.size)],
        "virtualize or split the focus scopes before replacing them",
      ),
    );
  }
  const root = checked.get(rootScopeId) ?? currentRoot;
  if (root.parentId !== undefined && root.parentId !== null) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a root scope without a parent"],
        [rootScopeId],
        "remove the parent from the configured root scope",
      ),
    );
  }
  for (const scope of checked.values()) {
    const parentId = scope.parentId;
    if (parentId === undefined || parentId === null) continue;
    if (parentId === scope.id || checked.get(parentId) === undefined) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["a parent scope that exists and differs from the child"],
          [scope.id, parentId],
          "admit the complete acyclic focus-scope ancestry",
        ),
      );
    }
    const seen = new Set<string>([scope.id]);
    let current: string | null | undefined = parentId;
    while (current !== undefined && current !== null) {
      if (seen.has(current)) {
        return failure(
          errorRecord(
            "interaction-focus-invalid",
            "interaction.focus.scope.replace",
            ["an acyclic focus-scope parent graph"],
            [scope.id, current],
            "repair the focus-scope ancestry before replacing it",
          ),
        );
      }
      seen.add(current);
      current = checked.get(current)?.parentId;
    }
  }
  const invokerError = validateScopeInvokers(checked);
  if (invokerError !== undefined) return failure(invokerError);
  return success(checked);
}

function validateScopeInvokers(
  scopes: ReadonlyMap<string, FocusScopeDefinition>,
): InteractionError | undefined {
  const scopeForNode = new Map<string, string>();
  for (const scope of scopes.values()) {
    for (const nodeId of scope.nodeIds) {
      const key = decimalId(nodeId);
      if (!scopeForNode.has(key)) scopeForNode.set(key, scope.id);
    }
  }
  for (const scope of scopes.values()) {
    if (scope.invokerId === undefined || scope.invokerId === null) continue;
    const invokerKey = decimalId(scope.invokerId);
    if (scopeForNode.get(invokerKey) === undefined) {
      return errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["an invoker node admitted by a focus scope"],
        [scope.id, invokerKey],
        "include the invoker in the parent scope before opening the modal",
      );
    }
    if (
      scope.parentId !== undefined &&
      scope.parentId !== null &&
      !scopes.get(scope.parentId)?.nodeIds.some((nodeId) => decimalId(nodeId) === invokerKey)
    ) {
      return errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["an invoker node in the declared parent scope"],
        [scope.id, scope.parentId, invokerKey],
        "restore focus through a node owned by the modal parent scope",
      );
    }
  }
  return undefined;
}
