import { createEntriesView, type EntryStore } from "./agent-stream-store.ts";
import type { AgentStreamEntry, AgentStreamSnapshot } from "./agent-stream-types.ts";

export function initialAgentStreamSnapshot(
  store: EntryStore,
  maxEntries: number,
  maxBytes: number,
  bytes: number,
  activeId: string | null,
  trimmed: number,
): AgentStreamSnapshot {
  return Object.freeze({
    kind: "agent-stream" as const,
    revision: 0n,
    status: "active" as const,
    entries: createEntriesView(store),
    maxEntries,
    maxBytes,
    bytes,
    activeId,
    trimmed,
  });
}

export function createAgentStreamSnapshot(
  previous: AgentStreamSnapshot,
  revision: bigint,
  store: EntryStore,
  bytes: number,
  activeId: string | null,
  trimmed: number,
): AgentStreamSnapshot {
  let entries: readonly AgentStreamEntry[] | undefined;
  return Object.freeze({
    kind: previous.kind,
    revision,
    status: previous.status,
    get entries(): readonly AgentStreamEntry[] {
      entries ??= createEntriesView(store);
      return entries;
    },
    maxEntries: previous.maxEntries,
    maxBytes: previous.maxBytes,
    bytes,
    activeId,
    trimmed,
  });
}
