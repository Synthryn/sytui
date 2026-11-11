import {
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import type { EntryStore } from "./agent-stream-store.ts";
import type { AgentStreamState, AgentStreamStateChange } from "./agent-stream-state.ts";
import {
  MAX_AGENT_STREAM_ID_LENGTH,
  type AgentStreamSnapshot,
  type AgentStreamUpdate,
} from "./agent-stream-types.ts";
import {
  byteLength,
  isAgentStreamUpdate,
  isLegalStatusTransition,
  normalizeEntry,
} from "./agent-stream-validation.ts";
import { nextActiveIdFor } from "./agent-stream-anchoring.ts";

export interface AgentStreamCommandHost {
  readonly snapshot: AgentStreamSnapshot;
  readonly state: AgentStreamState;
  active(operation: string): ControllerResult<true>;
  commitBatch(
    operation: string,
    store: EntryStore,
    bytes: number,
    trimmed: number,
    changed: readonly AgentStreamStateChange[],
    nextActiveId: string | null,
    removedIds: readonly string[],
  ): ControllerResult<AgentStreamSnapshot>;
}

export function createAgentStreamCommandHost(
  snapshot: AgentStreamSnapshot,
  state: AgentStreamState,
  active: AgentStreamCommandHost["active"],
  commitBatch: AgentStreamCommandHost["commitBatch"],
): AgentStreamCommandHost {
  return { snapshot, state, active, commitBatch };
}

export function updateAgentStreamEntries(
  host: AgentStreamCommandHost,
  operation: string,
  updates: readonly AgentStreamUpdate[],
): ControllerResult<AgentStreamSnapshot> {
  const active = host.active(operation);
  if (!active.ok) return active;
  try {
    if (!Array.isArray(updates)) {
      return failure(invalidInput(operation, typeof updates, "an update array"));
    }
    const updateCount = updates.length;
    if (!Number.isSafeInteger(updateCount) || updateCount < 1) {
      return success(host.snapshot);
    }
    if (updateCount > host.snapshot.maxEntries) {
      return failure(invalidInput(operation, String(updateCount), "a bounded update array"));
    }

    let store = host.state.store;
    let bytes = host.snapshot.bytes;
    let trimmed = host.snapshot.trimmed;
    let activeId = host.state.activeId;
    const seen = new Set<string>();
    const removedIds: string[] = [];
    const changed: AgentStreamStateChange[] = [];

    for (let index = 0; index < updateCount; index += 1) {
      const update: unknown = Reflect.get(updates, index);
      if (!isAgentStreamUpdate(update)) {
        return failure(invalidInput(operation, "malformed update", "a keyed stream update"));
      }
      if (
        update.id.length === 0 ||
        update.id.length > MAX_AGENT_STREAM_ID_LENGTH ||
        seen.has(update.id)
      ) {
        return failure(invalidInput(operation, update.id, "unique bounded stream entry IDs"));
      }
      seen.add(update.id);
      const slot = host.state.entrySlots.get(update.id);
      const blockKey = host.state.entryBlockKeys.get(update.id);
      if (slot === undefined || blockKey === undefined) {
        return failure(invalidInput(operation, update.id, "an existing stream entry ID"));
      }
      const current = store.get(slot, blockKey);
      if (current === undefined) {
        return failure(invalidInput(operation, update.id, "an existing stream entry"));
      }
      const normalized = normalizeEntry({ ...current, ...update.patch, id: update.id });
      if (!normalized.ok) return failure(normalized.error);
      if (!isLegalStatusTransition(current.status, normalized.value.status)) {
        return failure(
          invalidInput(
            operation,
            `${current.status}->${normalized.value.status}`,
            "a monotonic stream lifecycle transition",
          ),
        );
      }
      const size = byteLength(normalized.value);
      if (size > host.snapshot.maxBytes) {
        return failure(
          invalidInput(operation, String(size), "an updated entry within the byte bound"),
        );
      }
      store = store.replace(slot, blockKey, normalized.value);
      bytes += size - (host.state.entryBytes.get(update.id) ?? byteLength(current));
      const removedForUpdate: string[] = [];
      while (bytes > host.snapshot.maxBytes && store.count > 1) {
        const first = store.at(0);
        const removal = first?.entry.id === update.id ? store.removeSecond() : store.removeFirst();
        if (removal === null) break;
        store = removal.store;
        bytes -=
          host.state.entryBytes.get(removal.removed.entry.id) ?? byteLength(removal.removed.entry);
        removedIds.push(removal.removed.entry.id);
        removedForUpdate.push(removal.removed.entry.id);
        trimmed += 1;
      }
      if (bytes > host.snapshot.maxBytes) {
        return failure(
          invalidInput(operation, String(bytes), "an updated stream within the byte bound"),
        );
      }
      activeId = nextActiveIdFor(activeId, store, normalized.value, removedForUpdate);
      changed.push({ entry: normalized.value, slot });
    }
    return host.commitBatch(operation, store, bytes, trimmed, changed, activeId, removedIds);
  } catch (cause: unknown) {
    return failure(invalidInput(operation, describeCause(cause), "bounded stream updates"));
  }
}

export function dispatchAgentStreamCommand(
  host: AgentStreamCommandHost,
  input: ControllerInput,
  complete: (id: string) => ControllerResult<AgentStreamSnapshot>,
  cancel: (id: string) => ControllerResult<AgentStreamSnapshot>,
): ControllerResult<ControllerDispatch<AgentStreamSnapshot>> {
  const active = host.active("agentStream.dispatch");
  if (!active.ok) return active;
  if (input.kind !== "command") {
    return failure(invalidInput("agentStream.dispatch", input.kind, "a command input"));
  }
  const id = input.text;
  if (id === undefined || id.length === 0 || id.length > MAX_AGENT_STREAM_ID_LENGTH) {
    return failure(
      invalidInput("agentStream.dispatch", id ?? "missing", "a bounded stream entry ID"),
    );
  }
  const result =
    input.commandId === "stream.complete"
      ? complete(id)
      : input.commandId === "stream.cancel"
        ? cancel(id)
        : failure<AgentStreamSnapshot>(
            invalidInput("agentStream.dispatch", input.commandId, "stream.complete/cancel"),
          );
  if (!result.ok) return result;
  return success({
    commandId: input.commandId,
    changed: true,
    activated: true,
    snapshot: result.value,
  });
}
