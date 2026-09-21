import {
  ControllerBase,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import type { EntryStore } from "./agent-stream-store.ts";
import {
  materializeAgentStreamWindow,
  nextActiveIdFor,
  retainAgentStreamEntries,
} from "./agent-stream-anchoring.ts";
import {
  createAgentStreamCommandHost,
  dispatchAgentStreamCommand,
  updateAgentStreamEntries,
} from "./agent-stream-command.ts";
import { createAgentStreamSnapshot, initialAgentStreamSnapshot } from "./agent-stream-snapshot.ts";
import { AgentStreamState, type AgentStreamStateChange } from "./agent-stream-state.ts";
import {
  MAX_AGENT_STREAM_BYTES,
  MAX_AGENT_STREAM_ENTRIES,
  type AgentStreamControllerOptions,
  type AgentStreamEntry,
  type AgentStreamPatch,
  type AgentStreamSnapshot,
  type AgentStreamTextDeltaReceipt,
  type AgentStreamUpdate,
  type AgentStreamWindow,
} from "./agent-stream-types.ts";
import {
  boundedMaximum,
  byteLength,
  isAgentStreamEntryArray,
  normalizeEntries,
  normalizeEntry,
} from "./agent-stream-validation.ts";
import {
  appendText,
  normalizeTextDelta,
  replaceText,
  utf8ByteLength,
  type AgentStreamTextDelta,
} from "./agent-stream-text.ts";

export type {
  AgentStreamControllerOptions,
  AgentStreamEntry,
  AgentStreamEntryKind,
  AgentStreamEntryStatus,
  AgentStreamPatch,
  AgentStreamSnapshot,
  AgentStreamTextDeltaReceipt,
  AgentStreamUpdate,
  AgentStreamWindow,
} from "./agent-stream-types.ts";
export {
  MAX_AGENT_STREAM_BYTES,
  MAX_AGENT_STREAM_ENTRIES,
  MAX_AGENT_STREAM_ID_LENGTH,
  MAX_AGENT_STREAM_MATERIALIZED,
  MAX_AGENT_STREAM_TEXT_LENGTH,
} from "./agent-stream-types.ts";
export { MAX_TEXT_DELTA_BYTES, type AgentStreamTextDelta } from "./agent-stream-text.ts";

/** Keyed, bounded stream state for assistant/tool/reasoning transcripts. */
export class AgentStreamController extends ControllerBase<AgentStreamSnapshot> {
  #state: AgentStreamState;

  constructor(options: AgentStreamControllerOptions = {}) {
    const maxEntries = boundedMaximum(
      options.maxEntries ?? MAX_AGENT_STREAM_ENTRIES,
      MAX_AGENT_STREAM_ENTRIES,
    );
    const maxBytes = boundedMaximum(
      options.maxBytes ?? MAX_AGENT_STREAM_BYTES,
      MAX_AGENT_STREAM_BYTES,
    );
    const entries = normalizeEntries(options.entries ?? []);
    const retained = retainAgentStreamEntries(entries, maxEntries, maxBytes);
    const state = AgentStreamState.from(retained.entries);
    super(
      initialAgentStreamSnapshot(
        state.store,
        maxEntries,
        maxBytes,
        retained.bytes,
        state.activeId,
        retained.trimmed,
      ),
    );
    this.#state = state;
  }

  append(entry: AgentStreamEntry): ControllerResult<AgentStreamSnapshot> {
    const normalized = normalizeEntry(entry);
    if (!normalized.ok) return normalized;
    if (this.#state.entryBytes.has(normalized.value.id)) {
      return failure(
        invalidInput("agentStream.append", normalized.value.id, "a new stream entry ID"),
      );
    }
    const size = byteLength(normalized.value);
    if (size > this.snapshot.maxBytes) {
      return failure(
        invalidInput(
          "agentStream.append",
          String(size),
          "an entry within the configured byte bound",
        ),
      );
    }
    const slot = this.#state.nextSlot;
    let store = this.#state.store.append(slot, normalized.value);
    let bytes = this.snapshot.bytes + size;
    let trimmed = this.snapshot.trimmed;
    const removedIds: string[] = [];
    while (store.count > this.snapshot.maxEntries || bytes > this.snapshot.maxBytes) {
      const removal = store.removeFirst();
      if (removal === null) break;
      store = removal.store;
      bytes -=
        this.#state.entryBytes.get(removal.removed.entry.id) ?? byteLength(removal.removed.entry);
      removedIds.push(removal.removed.entry.id);
      trimmed += 1;
    }
    const nextActiveId = this.nextActiveId(store, normalized.value, removedIds);
    return this.commitEntries(
      "agentStream.append",
      store,
      bytes,
      trimmed,
      normalized.value,
      slot,
      nextActiveId,
      removedIds,
    );
  }

  /** Append a synchronous batch with one snapshot/listener publication. */
  appendMany(entries: readonly AgentStreamEntry[]): ControllerResult<AgentStreamSnapshot> {
    const active = this.active("agentStream.append-many");
    if (!active.ok) return active;
    try {
      if (!isAgentStreamEntryArray(entries)) {
        return failure(invalidInput("agentStream.append-many", typeof entries, "an entry array"));
      }
      const batchLength = entries.length;
      if (!Number.isSafeInteger(batchLength) || batchLength < 0) {
        return failure(
          invalidInput("agentStream.append-many", String(batchLength), "a bounded entry array"),
        );
      }
      if (batchLength === 0) return success(this.snapshot);
      if (batchLength > this.snapshot.maxEntries) {
        return failure(
          invalidInput(
            "agentStream.append-many",
            String(batchLength),
            `at most ${String(this.snapshot.maxEntries)} entries per batch`,
          ),
        );
      }

      const normalized: AgentStreamEntry[] = [];
      const ids = new Set<string>();
      for (let index = 0; index < batchLength; index += 1) {
        const entry = entries[index];
        const value = normalizeEntry(entry);
        if (!value.ok) return failure(value.error);
        if (this.#state.entryBytes.has(value.value.id) || ids.has(value.value.id)) {
          return failure(
            invalidInput("agentStream.append-many", value.value.id, "unique stream entry IDs"),
          );
        }
        ids.add(value.value.id);
        normalized.push(value.value);
      }

      let store = this.#state.store;
      let bytes = this.snapshot.bytes;
      let trimmed = this.snapshot.trimmed;
      let activeId = this.#state.activeId;
      const removedIds: string[] = [];
      const changed: AgentStreamStateChange[] = [];
      for (const entry of normalized) {
        const slot = this.#state.nextSlot + changed.length;
        const size = byteLength(entry);
        if (size > this.snapshot.maxBytes) {
          return failure(
            invalidInput(
              "agentStream.append-many",
              String(size),
              "entries within the configured byte bound",
            ),
          );
        }
        store = store.append(slot, entry);
        bytes += size;
        const removedForEntry: string[] = [];
        while (store.count > this.snapshot.maxEntries || bytes > this.snapshot.maxBytes) {
          const removal = store.removeFirst();
          if (removal === null) break;
          store = removal.store;
          bytes -=
            this.#state.entryBytes.get(removal.removed.entry.id) ??
            byteLength(removal.removed.entry);
          removedIds.push(removal.removed.entry.id);
          removedForEntry.push(removal.removed.entry.id);
          trimmed += 1;
        }
        activeId = nextActiveIdFor(activeId, store, entry, removedForEntry);
        changed.push({ entry, slot });
      }
      return this.commitBatch(
        "agentStream.append-many",
        store,
        bytes,
        trimmed,
        changed,
        activeId,
        removedIds,
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput("agentStream.append-many", describeCause(cause), "bounded stream entries"),
      );
    }
  }

  /** Return only a bounded logical window without materializing the full tree. */
  materialize(limit: number, offset = 0, followTail = true): AgentStreamWindow {
    return materializeAgentStreamWindow(this.#state.store, limit, offset, followTail);
  }

  update(id: string, patch: AgentStreamPatch): ControllerResult<AgentStreamSnapshot> {
    return this.updateEntries("agentStream.update", [{ id, patch }]);
  }

  /** Apply keyed mutations with one immutable snapshot and listener delivery. */
  updateMany(updates: readonly AgentStreamUpdate[]): ControllerResult<AgentStreamSnapshot> {
    return this.updateEntries("agentStream.update-many", updates);
  }

  /** Append bounded text to a running entry and retain the newest tail. */
  appendText(id: string, text: string): ControllerResult<AgentStreamTextDeltaReceipt> {
    return this.applyTextDelta({ id, kind: "append", text });
  }

  /** Replace bounded text in a running entry and retain the leading prefix. */
  replaceText(id: string, text: string): ControllerResult<AgentStreamTextDeltaReceipt> {
    return this.applyTextDelta({ id, kind: "replace", text });
  }

  /** Apply one keyed text mutation without materializing unrelated entries. */
  applyTextDelta(delta: AgentStreamTextDelta): ControllerResult<AgentStreamTextDeltaReceipt> {
    const active = this.active("agentStream.text-delta");
    if (!active.ok) return active;
    try {
      const normalizedDelta = normalizeTextDelta(delta);
      if (!normalizedDelta.ok) return normalizedDelta;
      const slot = this.#state.entrySlots.get(normalizedDelta.value.id);
      const blockKey = this.#state.entryBlockKeys.get(normalizedDelta.value.id);
      if (slot === undefined || blockKey === undefined) {
        return failure(
          invalidInput(
            "agentStream.text-delta",
            normalizedDelta.value.id,
            "an existing running stream entry ID",
          ),
        );
      }
      const current = this.#state.store.get(slot, blockKey);
      if (current === undefined) {
        return failure(
          invalidInput(
            "agentStream.text-delta",
            normalizedDelta.value.id,
            "an existing running stream entry",
          ),
        );
      }
      if (current.status !== "running") {
        return failure(
          invalidInput(
            "agentStream.text-delta",
            current.status,
            "a running stream entry that has not been cancelled or completed",
          ),
        );
      }

      const metadataBytes = byteLength({ ...current, content: "" });
      const maximumContentBytes = this.snapshot.maxBytes - metadataBytes;
      if (maximumContentBytes < 1) {
        return failure(
          invalidInput(
            "agentStream.text-delta",
            String(this.snapshot.maxBytes),
            "a byte bound that can retain the stream entry metadata",
          ),
        );
      }
      const content =
        normalizedDelta.value.kind === "append"
          ? appendText(current.content, normalizedDelta.value.text, maximumContentBytes)
          : replaceText(normalizedDelta.value.text, maximumContentBytes);
      const next = normalizeEntry({ ...current, content: content.value });
      if (!next.ok) return failure(next.error);
      const size = byteLength(next.value);
      if (size > this.snapshot.maxBytes) {
        return failure(
          invalidInput(
            "agentStream.text-delta",
            String(size),
            "a text entry within the configured byte bound",
          ),
        );
      }
      let store = this.#state.store.replace(slot, blockKey, next.value);
      let bytes =
        this.snapshot.bytes +
        size -
        (this.#state.entryBytes.get(current.id) ?? byteLength(current));
      let trimmed = this.snapshot.trimmed;
      const removedIds: string[] = [];
      while (bytes > this.snapshot.maxBytes && store.count > 1) {
        const first = store.at(0);
        const removal = first?.entry.id === current.id ? store.removeSecond() : store.removeFirst();
        if (removal === null) break;
        store = removal.store;
        bytes -=
          this.#state.entryBytes.get(removal.removed.entry.id) ?? byteLength(removal.removed.entry);
        removedIds.push(removal.removed.entry.id);
        trimmed += 1;
      }
      const activeId = nextActiveIdFor(this.#state.activeId, store, next.value, removedIds);
      const committed = this.commitBatch(
        "agentStream.text-delta",
        store,
        bytes,
        trimmed,
        [{ entry: next.value, slot }],
        activeId,
        removedIds,
      );
      if (!committed.ok) return failure(committed.error);
      return success(
        Object.freeze({
          id: normalizedDelta.value.id,
          kind: normalizedDelta.value.kind,
          sourceBytes: normalizedDelta.value.sourceBytes,
          bytes: utf8ByteLength(next.value.content),
          truncated: content.truncated,
          snapshot: committed.value,
        }),
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput("agentStream.text-delta", describeCause(cause), "a bounded text delta"),
      );
    }
  }

  /** Alias for callers that name the append operation as a delta. */
  appendDelta(id: string, text: string): ControllerResult<AgentStreamTextDeltaReceipt> {
    return this.appendText(id, text);
  }

  /** Alias for callers that name the replacement operation as a delta. */
  replaceDelta(id: string, text: string): ControllerResult<AgentStreamTextDeltaReceipt> {
    return this.replaceText(id, text);
  }

  private updateEntries(
    operation: string,
    updates: readonly AgentStreamUpdate[],
  ): ControllerResult<AgentStreamSnapshot> {
    return updateAgentStreamEntries(
      createAgentStreamCommandHost(
        this.snapshot,
        this.#state,
        (activeOperation) => this.active(activeOperation),
        (commitOperation, store, bytes, trimmed, changed, activeId, removedIds) =>
          this.commitBatch(commitOperation, store, bytes, trimmed, changed, activeId, removedIds),
      ),
      operation,
      updates,
    );
  }

  complete(id: string, content?: string): ControllerResult<AgentStreamSnapshot> {
    return this.update(id, { status: "completed", ...(content === undefined ? {} : { content }) });
  }

  fail(id: string, error: string): ControllerResult<AgentStreamSnapshot> {
    return this.update(id, { status: "failed", error });
  }

  cancel(id: string): ControllerResult<AgentStreamSnapshot> {
    return this.update(id, { status: "cancelled" });
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<AgentStreamSnapshot>> {
    return dispatchAgentStreamCommand(
      createAgentStreamCommandHost(
        this.snapshot,
        this.#state,
        (operation) => this.active(operation),
        (operation, store, bytes, trimmed, changed, activeId, removedIds) =>
          this.commitBatch(operation, store, bytes, trimmed, changed, activeId, removedIds),
      ),
      input,
      (id) => this.complete(id),
      (id) => this.cancel(id),
    );
  }

  private commitEntries(
    operation: string,
    store: EntryStore,
    bytes: number,
    trimmed: number,
    changedEntry: AgentStreamEntry,
    changedSlot: number,
    nextActiveId: string | null,
    removedIds: readonly string[],
  ): ControllerResult<AgentStreamSnapshot> {
    const next = createAgentStreamSnapshot(
      this.snapshot,
      this.nextRevision(),
      store,
      bytes,
      nextActiveId,
      trimmed,
    );
    const committed = this.commit(next);
    if (!committed.ok) return failure({ ...committed.error, operation });
    this.#state.commitSingle(store, changedEntry, changedSlot, nextActiveId, removedIds);
    return committed;
  }

  private commitBatch(
    operation: string,
    store: EntryStore,
    bytes: number,
    trimmed: number,
    changed: readonly AgentStreamStateChange[],
    nextActiveId: string | null,
    removedIds: readonly string[],
  ): ControllerResult<AgentStreamSnapshot> {
    const next = createAgentStreamSnapshot(
      this.snapshot,
      this.nextRevision(),
      store,
      bytes,
      nextActiveId,
      trimmed,
    );
    const committed = this.commit(next);
    if (!committed.ok) return failure({ ...committed.error, operation });
    this.#state.commitBatch(store, changed, nextActiveId, removedIds);
    return committed;
  }

  private nextActiveId(
    store: EntryStore,
    changedEntry: AgentStreamEntry,
    removedIds: readonly string[],
  ): string | null {
    return nextActiveIdFor(this.#state.activeId, store, changedEntry, removedIds);
  }
}
