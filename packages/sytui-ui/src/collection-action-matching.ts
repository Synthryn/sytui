import type { UIKey } from "@sytui/jsx";
import { collectionActionIdForNode, collectionActionKey } from "./component-utils.ts";

export function collectionActionMatches(
  actionId: string,
  nodeId: UIKey | undefined,
  collection: string,
  itemId: UIKey | undefined,
  index: number,
  phase: "select" | "toggle" | "expand" | "collapse" | "sort" = "select",
): boolean {
  if (
    nodeId !== undefined &&
    matchesActionId(
      actionId,
      nodeScopedActionId(nodeId, collectionActionKey(collection, itemId, index, phase)),
    )
  ) {
    return true;
  }
  if (
    matchesActionId(actionId, collectionActionIdForNode(nodeId, collection, itemId, index, phase))
  ) {
    return true;
  }
  return (
    nodeId !== undefined &&
    matchesActionId(
      actionId,
      collectionActionIdForNode(undefined, collection, itemId, index, phase),
    )
  );
}

function nodeScopedActionId(nodeId: UIKey, actionKey: UIKey): string {
  const nodeIdentity = canonicalIdentifier(String(nodeId));
  const keyIdentity = canonicalIdentifier(String(actionKey));
  return canonicalIdentifier(`action:${nodeIdentity}:key:${keyIdentity}`);
}

function matchesActionId(received: string, raw: string): boolean {
  return received === raw || received === canonicalIdentifier(raw);
}

function canonicalIdentifier(value: string): string {
  if (/^(?:0|[1-9][0-9]*)$/u.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}
