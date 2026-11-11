import { createElement } from "./elements.ts";
import { hasRemovedAncestor } from "./host-identity-tree.ts";
import { hasEnabledMotion, type MutationTransactionAllocator } from "./native-motion-intent.ts";
import type { StyleRetention } from "./style-retention.ts";
import type {
  HostRecord,
  ResolvedLifecycleMotion,
  ResolvedLifecycleMotionPhase,
} from "./host-identity.ts";
import type { SliceHandle } from "./mutation-slice.ts";
import type { UIElement, UIPropValue } from "./types.ts";

export function retainLifecycleTombstones(
  previousRecords: ReadonlyMap<string, HostRecord>,
  nextRecords: Map<string, HostRecord>,
  transactionAllocator: MutationTransactionAllocator | undefined,
  releasedTombstones: ReadonlySet<string>,
  reducedMotion: boolean,
): void {
  if (transactionAllocator === undefined) return;
  const removed = new Set(
    [...previousRecords.keys()].filter((identity) => !nextRecords.has(identity)),
  );
  const owners = new Map<string, HostRecord>();
  for (const [identity, previous] of previousRecords) {
    if (
      !removed.has(identity) ||
      hasRemovedAncestor(previous, removed, previousRecords, nextRecords)
    )
      continue;
    if (previous.tombstone) {
      const owner = previous.tombstoneOwner ?? identity;
      if (!releasedTombstones.has(owner) && !nextRecords.has(owner)) {
        const ownerRecord = previousRecords.get(owner);
        if (ownerRecord !== undefined) owners.set(owner, ownerRecord);
      }
    } else if (canRetainExit(previous, reducedMotion)) {
      owners.set(identity, previous);
    }
  }
  for (const [identity, record] of owners) {
    if (!releasedTombstones.has(identity))
      retainTombstoneSubtree(record, identity, previousRecords, nextRecords);
  }
}

function canRetainExit(record: HostRecord, reducedMotion: boolean): boolean {
  return (
    record.lifecycleMotion?.exit !== null &&
    record.lifecycleMotion?.exit !== undefined &&
    hasEnabledMotion(record.motion) &&
    record.motion.policy !== "reduced" &&
    !reducedMotion
  );
}

function retainTombstoneSubtree(
  record: HostRecord,
  owner: string,
  previousRecords: ReadonlyMap<string, HostRecord>,
  nextRecords: Map<string, HostRecord>,
): void {
  if (nextRecords.has(record.identity)) return;
  nextRecords.set(
    record.identity,
    Object.freeze({ ...record, tombstone: true, tombstoneOwner: owner }),
  );
  for (const childIdentity of record.childIdentities) {
    const child = previousRecords.get(childIdentity);
    if (child !== undefined) retainTombstoneSubtree(child, owner, previousRecords, nextRecords);
  }
}

export function resolveLifecycleMotion(
  element: UIElement,
  styleRetention: StyleRetention,
): ResolvedLifecycleMotion | null {
  const declaration = lifecycleMotionRecord(element.props.lifecycleMotion);
  if (declaration === null) return null;
  return Object.freeze({
    enter: resolveLifecycleMotionPhase(element, declaration.enter, styleRetention),
    exit: resolveLifecycleMotionPhase(element, declaration.exit, styleRetention),
  });
}

function resolveLifecycleMotionPhase(
  element: UIElement,
  style: UIPropValue | null,
  styleRetention: StyleRetention,
): ResolvedLifecycleMotionPhase | null {
  if (style === null) return null;
  const phase = createElement(element.kind, { style });
  return Object.freeze({ styles: styleRetention.resolveForHost(phase) });
}

function lifecycleMotionRecord(value: UIPropValue | undefined): {
  readonly enter: UIPropValue | null;
  readonly exit: UIPropValue | null;
} | null {
  if (value === undefined || value === null) return null;
  if (!isLifecycleRecord(value)) throw new TypeError("lifecycleMotion must be a bounded object");
  return Object.freeze({
    enter: lifecycleMotionStyle(value.enter),
    exit: lifecycleMotionStyle(value.exit),
  });
}

function lifecycleMotionStyle(value: UIPropValue | undefined): UIPropValue | null {
  if (value === undefined || value === null) return null;
  if (!isLifecycleRecord(value)) {
    throw new TypeError("lifecycleMotion phase must be a bounded style object");
  }
  const nested = value.style;
  if (nested !== undefined && nested !== null && !isLifecycleRecord(nested)) {
    throw new TypeError("lifecycleMotion phase style must be a bounded object");
  }
  if (isLifecycleRecord(nested)) return nested;
  return value;
}

function isLifecycleRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

export function sameHandle(first: SliceHandle, second: SliceHandle): boolean {
  return (
    first.session === second.session &&
    first.node === second.node &&
    first.generation === second.generation
  );
}

export function callbackWasRemoved(
  previous: HostRecord | undefined,
  callbackToken: bigint | null,
): boolean {
  return previous !== undefined && previous.callbackToken !== null && callbackToken === null;
}

export function sameHostKind(
  previous: HostRecord,
  kind: HostRecord["kind"],
  component: HostRecord["component"],
): boolean {
  return previous.kind === kind && previous.component === component;
}

export function textValue(element: UIElement): string | null {
  if (element.kind !== "text" && element.kind !== "input") return null;
  const value = element.props.text;
  return typeof value === "string" ? value : "";
}

export function maxBigInt(first: bigint, second: bigint): bigint {
  return first > second ? first : second;
}
