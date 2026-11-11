import { EntryStore } from "./agent-stream-store.ts";
import type { AgentStreamEntry } from "./agent-stream-types.ts";
import { byteLength } from "./agent-stream-validation.ts";

export interface AgentStreamStateChange {
  readonly entry: AgentStreamEntry;
  readonly slot: number;
}

/** Owns the persistent entry index and mutable lookup state behind snapshots. */
export class AgentStreamState {
  #entryBytes = new Map<string, number>();
  #entrySlots = new Map<string, number>();
  #entryBlockKeys = new Map<string, number>();
  #store: EntryStore;
  #nextSlot: number;
  #activeId: string | null;

  private constructor(entries: readonly AgentStreamEntry[]) {
    this.#store = EntryStore.from(entries);
    this.#nextSlot = entries.length;
    this.#activeId = entries.findLast((entry) => entry.status === "running")?.id ?? null;
    this.#entryBytes = new Map<string, number>(
      entries.map((entry) => [entry.id, byteLength(entry)]),
    );
    for (let slot = 0; slot < entries.length; slot += 1) {
      const entry = entries[slot];
      if (entry === undefined) continue;
      const blockKey = this.#store.blockKeyForSlot(slot);
      if (blockKey === undefined) throw new Error("stream entry block is missing");
      this.#entrySlots.set(entry.id, slot);
      this.#entryBlockKeys.set(entry.id, blockKey);
    }
  }

  static from(entries: readonly AgentStreamEntry[]): AgentStreamState {
    return new AgentStreamState(entries);
  }

  get store(): EntryStore {
    return this.#store;
  }

  get nextSlot(): number {
    return this.#nextSlot;
  }

  get activeId(): string | null {
    return this.#activeId;
  }

  get entryBytes(): ReadonlyMap<string, number> {
    return this.#entryBytes;
  }

  get entrySlots(): ReadonlyMap<string, number> {
    return this.#entrySlots;
  }

  get entryBlockKeys(): ReadonlyMap<string, number> {
    return this.#entryBlockKeys;
  }

  commitSingle(
    store: EntryStore,
    changedEntry: AgentStreamEntry,
    changedSlot: number,
    nextActiveId: string | null,
    removedIds: readonly string[],
  ): void {
    this.removeIds(removedIds);
    this.#entryBytes.set(changedEntry.id, byteLength(changedEntry));
    const blockKey = store.blockKeyForSlot(changedSlot);
    if (blockKey === undefined) throw new Error("stream entry block is missing");
    this.#entrySlots.set(changedEntry.id, changedSlot);
    this.#entryBlockKeys.set(changedEntry.id, blockKey);
    this.#store = store;
    this.#nextSlot = Math.max(this.#nextSlot, changedSlot + 1);
    this.#activeId = nextActiveId;
  }

  commitBatch(
    store: EntryStore,
    changed: readonly AgentStreamStateChange[],
    nextActiveId: string | null,
    removedIds: readonly string[],
  ): void {
    this.removeIds(removedIds);
    for (const changedEntry of changed) {
      const blockKey = store.blockKeyForSlot(changedEntry.slot);
      if (blockKey === undefined) continue;
      this.#entryBytes.set(changedEntry.entry.id, byteLength(changedEntry.entry));
      this.#entrySlots.set(changedEntry.entry.id, changedEntry.slot);
      this.#entryBlockKeys.set(changedEntry.entry.id, blockKey);
    }
    this.#store = store;
    const lastChanged = changed.at(-1);
    if (lastChanged !== undefined) this.#nextSlot = Math.max(this.#nextSlot, lastChanged.slot + 1);
    this.#activeId = nextActiveId;
  }

  private removeIds(removedIds: readonly string[]): void {
    for (const removedId of removedIds) {
      this.#entryBytes.delete(removedId);
      this.#entrySlots.delete(removedId);
      this.#entryBlockKeys.delete(removedId);
    }
  }
}
