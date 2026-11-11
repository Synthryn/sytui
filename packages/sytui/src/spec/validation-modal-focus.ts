import type { ContractError } from "./errors.ts";
import {
  normalizeJsonValue,
  parseJsonStrict,
  type JsonNormalizationLimits,
  type JsonObject,
  type JsonValue,
} from "./json.ts";
import { sha256CanonicalJson } from "./canonical-hash.ts";
import {
  MAX_MODAL_FOCUS_OBJECT_PROPERTIES,
  MAX_MODAL_FOCUS_REFERENCES,
  MAX_MODAL_FOCUS_SCOPES,
  MODAL_FOCUS_SCHEMA,
  type ModalFocusEntrypoint,
} from "./schema-modal-focus.ts";
import { validateSchemaNode } from "./validation-schema.ts";
import {
  asJsonArray,
  asJsonObject,
  crossReferenceIssue,
  internalShapeIssue,
  issue,
  resourceIssue,
  stringField,
  type ValidationIssue,
} from "./validation-shared.ts";

export const MAX_MODAL_FOCUS_VALUE_BYTES = 1_048_576;
export { MAX_MODAL_FOCUS_REFERENCES, MAX_MODAL_FOCUS_SCOPES };

const MODAL_FOCUS_NORMALIZATION_LIMITS: JsonNormalizationLimits = {
  maxArrayLength: MAX_MODAL_FOCUS_REFERENCES,
  maxObjectEntries: MAX_MODAL_FOCUS_OBJECT_PROPERTIES,
  maxSerializedBytes: MAX_MODAL_FOCUS_VALUE_BYTES,
};

const UINT64_FIELD_NAMES = new Set([
  "generation",
  "nodeId",
  "ownerGeneration",
  "policyRevision",
  "sceneRevision",
  "nextPolicyRevision",
  "publishedSceneRevision",
]);
const UINT64_MAX = 18_446_744_073_709_551_615n;

interface ScopeIndex {
  readonly id: string;
  readonly modal: boolean;
  readonly parentId: string | null;
  readonly nodes: ReadonlySet<string>;
}

interface GraphIndex {
  readonly scopes: ReadonlyMap<string, ScopeIndex>;
  readonly nodes: ReadonlySet<string>;
}

export function validateModalFocusJson(
  entrypoint: ModalFocusEntrypoint,
  input: string,
): ValidationIssue | null {
  if (utf8LengthExceeds(input, MAX_MODAL_FOCUS_VALUE_BYTES)) {
    return resourceIssue(
      "$",
      `serialized modal-focus input of at most ${MAX_MODAL_FOCUS_VALUE_BYTES} UTF-8 bytes`,
    );
  }
  const parsed = parseJsonStrict(input, MODAL_FOCUS_NORMALIZATION_LIMITS);
  if (!parsed.ok) return contractErrorIssue(parsed.error);
  return validateNormalizedValue(entrypoint, parsed.value);
}

export function validateModalFocusAdmission(
  entrypoint: ModalFocusEntrypoint,
  candidate: unknown,
): ValidationIssue | null {
  const normalized = normalizeJsonValue(candidate, MODAL_FOCUS_NORMALIZATION_LIMITS);
  if (!normalized.ok) return contractErrorIssue(normalized.error);
  return validateNormalizedValue(entrypoint, normalized.value);
}

function validateNormalizedValue(
  entrypoint: ModalFocusEntrypoint,
  value: JsonValue,
): ValidationIssue | null {
  const schema = MODAL_FOCUS_SCHEMA.$defs[entrypoint];
  if (schema === undefined) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      "$",
      "a declared modal-focus entrypoint",
      "select a declared modal-focus entrypoint",
    );
  }
  const schemaIssue = validateSchemaNode(schema, value, MODAL_FOCUS_SCHEMA, "$", 0);
  if (schemaIssue !== null) return schemaIssue;

  const uint64Issue = validateUint64Ranges(value);
  if (uint64Issue !== null) return uint64Issue;
  if (countReferences(value) > MAX_MODAL_FOCUS_REFERENCES) {
    return resourceIssue(
      "$",
      `at most ${MAX_MODAL_FOCUS_REFERENCES} aggregate modal-focus references`,
    );
  }
  if (countScopes(value) > MAX_MODAL_FOCUS_SCOPES) {
    return resourceIssue("$", `at most ${MAX_MODAL_FOCUS_SCOPES} aggregate modal scopes`);
  }

  switch (entrypoint) {
    case "ModalFocusRequest": {
      const request = asJsonObject(value);
      if (request?.operation === "replace") {
        const graph = request.graph;
        if (graph === undefined) return internalShapeIssue("$.graph");
        return buildGraphIndex(graph, "$.graph").issue;
      }
      return null;
    }
    case "ModalFocusPrepared":
    case "ModalFocusPublished":
      return validateResponse(value);
    case "ModalFocusControlResult": {
      const result = asJsonObject(value);
      if (result?.kind !== "published") return null;
      return validateResponse(value);
    }
    case "ModalFocusError":
      return null;
  }
}

function validateResponse(value: JsonValue): ValidationIssue | null {
  const response = asJsonObject(value);
  const mirror = asJsonObject(response?.mirror);
  if (response === null || mirror === null) return internalShapeIssue("$.mirror");
  const graph = mirror.graph;
  if (graph === undefined) return internalShapeIssue("$.mirror.graph");
  const graphIndex = buildGraphIndex(graph, "$.mirror.graph");
  if (graphIndex.issue !== null) return graphIndex.issue;
  if (graphIndex.index === null) return internalShapeIssue("$.mirror.graph");
  const mirrorIssue = validateMirror(mirror, graphIndex.index);
  if (mirrorIssue !== null) return mirrorIssue;
  return validateReceiptDigest(response);
}

function buildGraphIndex(
  graphValue: JsonValue,
  path: string,
): Readonly<{ readonly index: GraphIndex | null; readonly issue: ValidationIssue | null }> {
  const graph = asJsonObject(graphValue);
  const scopes = asJsonArray(graph?.scopes);
  const rootId = stringField(graph, "rootScopeId");
  if (graph === null || scopes === null || rootId === null) {
    return { index: null, issue: internalShapeIssue(path) };
  }

  const scopesById = new Map<string, ScopeIndex>();
  const nodeIdentities = new Set<string>();
  for (let index = 0; index < scopes.length; index += 1) {
    const scope = asJsonObject(scopes[index]);
    const id = stringField(scope, "id");
    const nodes = asJsonArray(scope?.nodes);
    if (scope === null || id === null || nodes === null) {
      return { index: null, issue: internalShapeIssue(`${path}.scopes[${index}]`) };
    }
    if (scopesById.has(id)) {
      return {
        index: null,
        issue: crossReferenceIssue(`${path}.scopes[${index}].id`, "unique scope IDs"),
      };
    }
    if (typeof scope.modal !== "boolean") {
      return { index: null, issue: internalShapeIssue(`${path}.scopes[${index}].modal`) };
    }
    const parentId = scope.parentId;
    if (parentId !== null && typeof parentId !== "string") {
      return { index: null, issue: internalShapeIssue(`${path}.scopes[${index}].parentId`) };
    }
    const scopeNodes = new Set<string>();
    for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
      const key = nodeIdentityKey(nodes[nodeIndex]);
      if (key === null) {
        return {
          index: null,
          issue: internalShapeIssue(`${path}.scopes[${index}].nodes[${nodeIndex}]`),
        };
      }
      if (nodeIdentities.has(key)) {
        return {
          index: null,
          issue: crossReferenceIssue(
            `${path}.scopes[${index}].nodes[${nodeIndex}]`,
            "a node identity owned by exactly one scope",
          ),
        };
      }
      nodeIdentities.add(key);
      scopeNodes.add(key);
    }
    scopesById.set(id, {
      id,
      modal: scope.modal,
      parentId,
      nodes: scopeNodes,
    });
  }

  if (!scopesById.has(rootId)) {
    return {
      index: null,
      issue: crossReferenceIssue(`${path}.rootScopeId`, "an existing root scope"),
    };
  }
  for (const [index, scope] of [...scopesById.values()].entries()) {
    if ((scope.id === rootId) !== (scope.parentId === null)) {
      return {
        index: null,
        issue: crossReferenceIssue(
          `${path}.scopes[${index}].parentId`,
          "null only for the declared root scope",
        ),
      };
    }
    const visited = new Set<string>();
    let current: ScopeIndex = scope;
    while (current.parentId !== null) {
      if (visited.has(current.id)) {
        return {
          index: null,
          issue: issue(
            "SYTUI_GRAPH_CYCLE",
            path,
            "a complete acyclic scope graph",
            "remove the scope-parent cycle before retrying",
          ),
        };
      }
      visited.add(current.id);
      const parent = scopesById.get(current.parentId);
      if (parent === undefined) {
        return {
          index: null,
          issue: crossReferenceIssue(
            `${path}.scopes[${index}].parentId`,
            "an existing parent scope in the same complete graph",
          ),
        };
      }
      current = parent;
    }
    if (current.id !== rootId) {
      return {
        index: null,
        issue: crossReferenceIssue(`${path}.scopes[${index}]`, "a scope reachable from the root"),
      };
    }
  }
  return { index: { scopes: scopesById, nodes: nodeIdentities }, issue: null };
}

function validateMirror(mirror: JsonObject, graph: GraphIndex): ValidationIssue | null {
  const activeScopeId = stringField(mirror, "activeScopeId");
  const activeScope = activeScopeId === null ? undefined : graph.scopes.get(activeScopeId);
  if (activeScope === undefined) {
    return crossReferenceIssue("$.mirror.activeScopeId", "an existing scope in the receipt graph");
  }

  const modalStack = asJsonArray(mirror.modalStack);
  const selectedNodes = asJsonArray(mirror.selectedNodes);
  if (modalStack === null || selectedNodes === null) return internalShapeIssue("$.mirror");
  const modalIds = new Set<string>();
  const orderedModalIds: string[] = [];
  for (let index = 0; index < modalStack.length; index += 1) {
    const scopeId = stringField(asJsonObject(modalStack[index]), "scopeId");
    if (scopeId === null) {
      return crossReferenceIssue(
        `$.mirror.modalStack[${index}].scopeId`,
        "a unique existing modal scope",
      );
    }
    const scope = graph.scopes.get(scopeId);
    if (scope === undefined || !scope.modal || modalIds.has(scopeId)) {
      return crossReferenceIssue(
        `$.mirror.modalStack[${index}].scopeId`,
        "a unique existing modal scope",
      );
    }
    modalIds.add(scopeId);
    orderedModalIds.push(scopeId);
  }
  if (orderedModalIds.length > 0 && orderedModalIds[orderedModalIds.length - 1] !== activeScopeId) {
    return crossReferenceIssue(
      "$.mirror.activeScopeId",
      "the top modal scope when the modal stack is nonempty",
    );
  }
  for (let index = 1; index < orderedModalIds.length; index += 1) {
    const ancestorId = orderedModalIds[index - 1];
    const descendantId = orderedModalIds[index];
    if (ancestorId === undefined || descendantId === undefined) continue;
    let current = graph.scopes.get(descendantId);
    let foundAncestor = false;
    while (current !== undefined && current.parentId !== null) {
      if (current.parentId === ancestorId) {
        foundAncestor = true;
        break;
      }
      current = graph.scopes.get(current.parentId);
    }
    if (!foundAncestor) {
      return crossReferenceIssue(
        `$.mirror.modalStack[${index}].scopeId`,
        "an ancestor-ordered modal scope",
      );
    }
  }
  for (let index = 0; index < selectedNodes.length; index += 1) {
    const key = nodeIdentityKey(selectedNodes[index]);
    if (key === null || !graph.nodes.has(key)) {
      return crossReferenceIssue(
        `$.mirror.selectedNodes[${index}]`,
        "a node identity in the complete receipt graph",
      );
    }
  }
  const focusedNode = mirror.focusedNode;
  if (focusedNode !== null) {
    const key = nodeIdentityKey(focusedNode);
    if (key === null || !activeScope.nodes.has(key)) {
      return crossReferenceIssue(
        "$.mirror.focusedNode",
        "a node identity owned by the active scope",
      );
    }
  }
  return null;
}

function validateReceiptDigest(response: JsonObject): ValidationIssue | null {
  const receiptDigest = stringField(response, "receiptDigest");
  if (receiptDigest === null) return internalShapeIssue("$.receiptDigest");
  const payload: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(response)) {
    if (key !== "kind" && key !== "receiptDigest" && key !== "publishedSceneRevision") {
      payload[key] = value;
    }
  }
  if (sha256CanonicalJson(payload) !== receiptDigest) {
    return crossReferenceIssue(
      "$.receiptDigest",
      "the canonical digest of the exact response payload",
    );
  }
  return null;
}

function validateUint64Ranges(value: JsonValue, path = "$", key?: string): ValidationIssue | null {
  if (key !== undefined && UINT64_FIELD_NAMES.has(key)) {
    if (typeof value !== "string") return null;
    if (BigInt(value) > UINT64_MAX) {
      return issue(
        "SYTUI_ID_OUT_OF_RANGE",
        path,
        "an unsigned 64-bit decimal string",
        "use a value from 0 through 18446744073709551615",
      );
    }
  }
  const values = asJsonArray(value);
  if (values !== null) {
    for (let index = 0; index < values.length; index += 1) {
      const child = values[index];
      if (child === undefined) continue;
      const childIssue = validateUint64Ranges(child, `${path}[${index}]`);
      if (childIssue !== null) return childIssue;
    }
  } else if (typeof value === "object" && value !== null) {
    for (const [childKey, child] of Object.entries(value)) {
      const childIssue = validateUint64Ranges(child, `${path}.${childKey}`, childKey);
      if (childIssue !== null) return childIssue;
    }
  }
  return null;
}

function countReferences(value: JsonValue, key?: string): number {
  const values = asJsonArray(value);
  if (key === "nodes" || key === "selectedNodes" || key === "escapeIds") {
    return values === null ? 0 : values.length;
  }
  if ((key === "parentId" || key === "focusedNode" || key === "node") && value !== null) return 1;
  if (key === "scopeId" || key === "activeScopeId" || key === "rootScopeId") return 1;
  if (values !== null) {
    let count = 0;
    for (const child of values) count += countReferences(child);
    return count;
  }
  if (typeof value === "object" && value !== null) {
    let count = 0;
    for (const [childKey, child] of Object.entries(value)) {
      count += countReferences(child, childKey);
    }
    return count;
  }
  return 0;
}

function countScopes(value: JsonValue, key?: string): number {
  const values = asJsonArray(value);
  if (key === "scopes") return values === null ? 0 : values.length;
  if (values !== null) {
    let count = 0;
    for (const child of values) count += countScopes(child);
    return count;
  }
  if (typeof value === "object" && value !== null) {
    let count = 0;
    for (const [childKey, child] of Object.entries(value)) count += countScopes(child, childKey);
    return count;
  }
  return 0;
}

function nodeIdentityKey(value: JsonValue | undefined): string | null {
  const node = asJsonObject(value);
  const nodeId = stringField(node, "nodeId");
  const generation = stringField(node, "generation");
  return nodeId === null || generation === null ? null : `${generation}\u0000${nodeId}`;
}

function contractErrorIssue(error: ContractError): ValidationIssue {
  return issue(error.code, "$", error.expected.join("; "), error.remedy);
}

function utf8LengthExceeds(value: string, limit: number): boolean {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
    if (bytes > limit) return true;
  }
  return false;
}
