import type { JsonObject, JsonValue } from "./json.ts";
import {
  asJsonArray,
  asJsonObject,
  collectUniqueIds,
  crossReferenceIssue,
  detectGraphCycle,
  internalShapeIssue,
  numberField,
  stringField,
  type ValidationIssue,
} from "./validation-shared.ts";

export function validateAccessibilitySnapshot(value: JsonValue): ValidationIssue | null {
  const snapshot = asJsonObject(value);
  const nodes = asJsonArray(snapshot?.nodes);
  const projection = asJsonArray(snapshot?.textualProjection);
  const updates = asJsonArray(snapshot?.liveUpdates);
  if (snapshot === null || nodes === null || projection === null || updates === null)
    return internalShapeIssue("$");
  const nodeIds = collectUniqueIds(nodes, "$.nodes");
  if (nodeIds.issue !== null) return nodeIds.issue;
  const childrenByNode = new Map<string, readonly JsonValue[]>();
  for (const nodeValue of nodes) {
    const node = asJsonObject(nodeValue);
    const id = stringField(node, "id");
    if (id === null) return internalShapeIssue("$.nodes");
    childrenByNode.set(id, []);
  }
  for (let index = 0; index < nodes.length; index += 1) {
    const node = asJsonObject(nodes[index]);
    const id = stringField(node, "id");
    const parentId = node?.parentId;
    const relationships = asJsonArray(node?.relationships);
    if (node === null || id === null || relationships === null) {
      return internalShapeIssue(`$.nodes[${index}]`);
    }
    if (parentId !== null) {
      if (typeof parentId !== "string" || !nodeIds.ids.has(parentId)) {
        return crossReferenceIssue(
          `$.nodes[${index}].parentId`,
          "an existing accessibility parent",
        );
      }
      const children = childrenByNode.get(parentId);
      if (children === undefined) return internalShapeIssue(`$.nodes[${index}]`);
      childrenByNode.set(parentId, [...children, id]);
    }
    const referenceIssue = validateNodeReferences(node, relationships, index, nodeIds.ids);
    if (referenceIssue !== null) return referenceIssue;
  }
  const cycleIssue = detectGraphCycle(childrenByNode, "$.nodes");
  if (cycleIssue !== null) return cycleIssue;
  if (
    snapshot.focusedNodeId !== null &&
    (typeof snapshot.focusedNodeId !== "string" || !nodeIds.ids.has(snapshot.focusedNodeId))
  ) {
    return crossReferenceIssue("$.focusedNodeId", "an existing accessibility node");
  }
  return validateProjection(projection, nodeIds.ids) ?? validateLiveUpdates(updates, nodeIds.ids);
}

function validateProjection(
  projection: readonly JsonValue[],
  ids: ReadonlySet<string>,
): ValidationIssue | null {
  const orders = new Set<number>();
  for (let index = 0; index < projection.length; index += 1) {
    const record = asJsonObject(projection[index]);
    const nodeId = stringField(record, "nodeId");
    const order = numberField(record, "order");
    if (nodeId === null || order === null || !ids.has(nodeId) || orders.has(order)) {
      return crossReferenceIssue(
        `$.textualProjection[${index}]`,
        "unique ordered records for existing nodes",
      );
    }
    orders.add(order);
  }
  return null;
}

function validateLiveUpdates(
  updates: readonly JsonValue[],
  ids: ReadonlySet<string>,
): ValidationIssue | null {
  for (let index = 0; index < updates.length; index += 1) {
    const nodeId = stringField(asJsonObject(updates[index]), "nodeId");
    if (nodeId === null || !ids.has(nodeId)) {
      return crossReferenceIssue(
        `$.liveUpdates[${index}].nodeId`,
        "an existing accessibility node",
      );
    }
  }
  return null;
}

function validateNodeReferences(
  node: JsonObject,
  relationships: readonly JsonValue[],
  index: number,
  ids: ReadonlySet<string>,
): ValidationIssue | null {
  for (const relationship of relationships) {
    if (typeof relationship !== "string" || !ids.has(relationship)) {
      return crossReferenceIssue(`$.nodes[${index}].relationships`, "existing accessibility nodes");
    }
  }
  const activeDescendant = asJsonObject(node.state)?.activeDescendant;
  if (
    activeDescendant !== undefined &&
    (typeof activeDescendant !== "string" || !ids.has(activeDescendant))
  ) {
    return crossReferenceIssue(
      `$.nodes[${index}].state.activeDescendant`,
      "an existing accessibility node",
    );
  }
  if (node.redacted === true && node.value !== null) {
    return crossReferenceIssue(`$.nodes[${index}].value`, "null for a redacted sensitive value");
  }
  const textRange = asJsonObject(node.textRange);
  if (textRange !== null) {
    const start = numberField(textRange, "start");
    const end = numberField(textRange, "end");
    if (start === null || end === null || start > end) {
      return crossReferenceIssue(`$.nodes[${index}].textRange`, "an ordered text range");
    }
  }
  return null;
}
