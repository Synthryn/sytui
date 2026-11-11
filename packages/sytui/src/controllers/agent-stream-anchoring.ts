import type { EntryStore } from "./agent-stream-store.ts";
import {
  MAX_AGENT_STREAM_MATERIALIZED,
  type AgentStreamEntry,
  type AgentStreamWindow,
} from "./agent-stream-types.ts";
import { byteLength } from "./agent-stream-validation.ts";

/** Keep the newest bounded suffix when the stream exceeds its configured window. */
export function retainAgentStreamEntries(
  entries: readonly AgentStreamEntry[],
  maxEntries: number,
  maxBytes: number,
): {
  readonly entries: readonly AgentStreamEntry[];
  readonly bytes: number;
  readonly trimmed: number;
} {
  const retained: AgentStreamEntry[] = [];
  let bytes = 0;
  let trimmed = 0;
  for (let index = entries.length - 1; index >= 0 && retained.length < maxEntries; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const size = byteLength(entry);
    if (size > maxBytes || bytes + size > maxBytes) {
      trimmed += 1;
      if (retained.length > 0) break;
      continue;
    }
    retained.push(entry);
    bytes += size;
  }
  retained.reverse();
  return {
    entries: Object.freeze(retained),
    bytes,
    trimmed: Math.max(trimmed, entries.length - retained.length),
  };
}

/** Keep the active entry anchored to the newest running row still in the store. */
export function nextActiveIdFor(
  currentActiveId: string | null,
  store: EntryStore,
  changedEntry: AgentStreamEntry,
  removedIds: readonly string[],
): string | null {
  if (changedEntry.status === "running") currentActiveId = changedEntry.id;
  if (changedEntry.status === "running") return currentActiveId;
  let needsSearch = false;
  if (currentActiveId === changedEntry.id) {
    currentActiveId = null;
    needsSearch = true;
  }
  if (currentActiveId !== null && removedIds.includes(currentActiveId)) {
    currentActiveId = null;
    needsSearch = true;
  }
  if (currentActiveId !== null) return currentActiveId;
  if (!needsSearch) return null;
  return store.reverseFind((entry) => entry.status === "running")?.entry.id ?? null;
}

/** Materialize a bounded window while preserving tail-following and offset semantics. */
export function materializeAgentStreamWindow(
  store: EntryStore,
  limit: number,
  offset = 0,
  followTail = true,
): AgentStreamWindow {
  const bounded = boundedMaterialized(limit);
  const total = store.count;
  const requestedOffset = boundedOffset(offset, total);
  const start = followTail
    ? Math.max(0, total - bounded)
    : Math.min(Math.max(0, requestedOffset), Math.max(0, total - bounded));
  const end = Math.min(total, start + bounded);
  const entries: AgentStreamEntry[] = [];
  for (let index = start; index < end; index += 1) {
    const value = store.at(index)?.entry;
    if (value !== undefined) entries.push(value);
  }
  return Object.freeze({
    entries: Object.freeze(entries),
    end,
    hasEarlier: start > 0,
    hasLater: end < total,
    start,
    total,
  });
}

function boundedMaterialized(value: number): number {
  if (!Number.isFinite(value)) return MAX_AGENT_STREAM_MATERIALIZED;
  return Math.max(1, Math.min(MAX_AGENT_STREAM_MATERIALIZED, Math.floor(value)));
}

function boundedOffset(value: number, total: number): number {
  if (Number.isNaN(value) || !Number.isFinite(value))
    return value === Number.POSITIVE_INFINITY ? total : 0;
  return Math.trunc(value);
}
