import type { ControllerSnapshot } from "@sytui/controllers";
import type { UIKey } from "@sytui/jsx";

import { collectionActionIdForNode } from "./component-utils.ts";

interface ChartDatumActionTarget {
  readonly id: string;
  readonly index: number;
}

interface ChartInteractionSnapshot extends ControllerSnapshot {
  readonly kind: "chart-interaction";
  readonly datums: readonly ChartDatumActionTarget[];
}

/** Resolve chart action identities before pointer coordinates are consulted. */
export function chartInteractionIndexForAction(
  snapshot: ControllerSnapshot,
  actionId: UIKey,
  nodeId?: UIKey,
): number | undefined {
  if (!isChartInteractionSnapshot(snapshot)) return undefined;
  const candidate = String(actionId);
  return snapshot.datums.find((datum) => {
    if (datum.id === candidate || canonicalIdentifier(datum.id) === candidate) return true;
    const scoped = collectionActionIdForNode(nodeId, "chart-point", datum.id, datum.index);
    return matchesActionId(candidate, scoped);
  })?.index;
}

export function isChartInteractionSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is ChartInteractionSnapshot {
  if (
    !("kind" in snapshot) ||
    snapshot.kind !== "chart-interaction" ||
    !("datums" in snapshot) ||
    !Array.isArray(snapshot.datums)
  ) {
    return false;
  }
  const datums: unknown = snapshot.datums;
  return Array.isArray(datums) && datums.every(isChartDatumActionTarget);
}

function isChartDatumActionTarget(value: unknown): value is ChartDatumActionTarget {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return (
    "id" in value &&
    typeof value.id === "string" &&
    "index" in value &&
    typeof value.index === "number"
  );
}

function canonicalIdentifier(value: string): string {
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}

function matchesActionId(received: string, raw: string): boolean {
  return received === raw || received === canonicalIdentifier(raw);
}
