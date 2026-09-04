import {
  DEFAULT_LOG_VIEWER_MATERIALIZED,
  MAX_LOG_VIEWER_LINE_LENGTH,
  MAX_LOG_VIEWER_MATERIALIZED,
  type LogViewerEntry,
} from "./log-viewer.ts";
import type { UIKey } from "@sytui/jsx";

export const MAX_LOG_VIEWER_RETENTION = 8_192;

/** Caller-owned filtering hook applied before search and row materialization. */
export type LogViewerFilter = (entry: LogViewerEntry) => boolean;

/** Stable selection state for a log row or logical record. */
export interface LogViewerSelection {
  readonly activeId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
  readonly selectionAnchorId?: UIKey | null;
}

/** Minimal retained stream snapshot consumed by `LogViewer`. */
export interface LogViewerSnapshot {
  readonly entries: readonly LogViewerEntry[];
  readonly followTail: boolean;
  readonly paused: boolean;
  readonly trimmed: number;
  readonly revision: number;
}

/** Append/replace state for callers that need a retained streaming log. */
export interface LogViewerControllerOptions {
  readonly entries?: readonly LogViewerEntry[];
  readonly maxEntries?: number;
  readonly followTail?: boolean;
}

/** A deliberately small retained stream model; parsing remains caller-owned. */
export class LogViewerController {
  readonly #maxEntries: number;
  #entries: readonly LogViewerEntry[];
  #followTail: boolean;
  #paused: boolean;
  #trimmed = 0;
  #revision = 0;
  #anchorId: string | undefined;
  #nextId = 0;

  constructor(options: LogViewerControllerOptions = {}) {
    this.#maxEntries = boundedRetention(options.maxEntries);
    const normalized = (options.entries ?? []).map((entry, index) =>
      normalizeEntry(entry, `log-${String(index)}`),
    );
    const ids = new Set<string>();
    for (const entry of normalized) {
      const id = requiredEntryId(entry);
      if (ids.has(id)) throw new Error("duplicate log entry ID");
      ids.add(id);
    }
    const retained = retainEntries(normalized, this.#maxEntries);
    this.#entries = retained.entries;
    this.#trimmed = retained.trimmed;
    this.#nextId = normalized.length;
    this.#followTail = options.followTail ?? true;
    this.#paused = !this.#followTail;
  }

  get snapshot(): LogViewerSnapshot {
    return Object.freeze({
      entries: this.#entries,
      followTail: this.#followTail,
      paused: this.#paused,
      trimmed: this.#trimmed,
      revision: this.#revision,
    });
  }

  /** Current first visible record when the stream is paused. */
  get anchorId(): string | undefined {
    return this.#anchorId;
  }

  append(entry: LogViewerEntry): LogViewerSnapshot {
    return this.appendMany([entry]);
  }

  appendMany(entries: readonly LogViewerEntry[]): LogViewerSnapshot {
    const used = new Set(this.#entries.map(requiredEntryId));
    for (const entry of entries) {
      if (entry.id !== undefined) used.add(String(entry.id));
    }
    const candidates = entries.map((entry) => {
      if (entry.id !== undefined) return normalizeEntry(entry, entry.id);
      let id = `log-${String(this.#nextId++)}`;
      while (used.has(id)) id = `log-${String(this.#nextId++)}`;
      used.add(id);
      return normalizeEntry(entry, id);
    });
    const existing = new Set(this.#entries.map(requiredEntryId));
    const batch = new Set<string>();
    for (const entry of candidates) {
      const id = requiredEntryId(entry);
      if (existing.has(id) || batch.has(id)) throw new Error("duplicate log entry ID");
      batch.add(id);
    }
    const next = this.#entries.concat(candidates);
    const retained = retainEntries(next, this.#maxEntries);
    this.#entries = retained.entries;
    this.#trimmed += retained.trimmed;
    this.#preserveAnchor();
    this.#revision += 1;
    return this.snapshot;
  }

  replace(entry: LogViewerEntry): LogViewerSnapshot;
  replace(id: UIKey, entry: LogViewerEntry): LogViewerSnapshot;
  replace(idOrEntry: UIKey | LogViewerEntry, suppliedEntry?: LogViewerEntry): LogViewerSnapshot {
    const entry = typeof idOrEntry === "object" ? idOrEntry : { ...suppliedEntry, id: idOrEntry };
    const id = requiredEntryId(entry);
    const index = this.#entries.findIndex((candidate) => requiredEntryId(candidate) === id);
    if (index < 0) throw new Error("log entry ID is not retained");
    const next = this.#entries.slice();
    next[index] = normalizeEntry(entry, id);
    this.#entries = Object.freeze(next);
    this.#revision += 1;
    return this.snapshot;
  }

  update(id: UIKey, patch: Readonly<Partial<Omit<LogViewerEntry, "id">>>): LogViewerSnapshot {
    const current = this.#entries.find((entry) => requiredEntryId(entry) === String(id));
    if (current === undefined) throw new Error("log entry ID is not retained");
    return this.replace({ ...current, ...patch, id: current.id });
  }

  pause(): LogViewerSnapshot {
    this.#paused = true;
    this.#followTail = false;
    this.#revision += 1;
    return this.snapshot;
  }

  setPaused(paused: boolean): LogViewerSnapshot {
    if (typeof paused !== "boolean") throw new TypeError("paused must be a boolean");
    return paused ? this.pause() : this.resume();
  }

  resume(): LogViewerSnapshot {
    this.#paused = false;
    this.#followTail = true;
    this.#anchorId = undefined;
    this.#revision += 1;
    return this.snapshot;
  }

  setFollowTail(followTail: boolean): LogViewerSnapshot {
    if (typeof followTail !== "boolean") throw new TypeError("followTail must be a boolean");
    this.#followTail = followTail;
    this.#paused = !followTail;
    if (followTail) this.#anchorId = undefined;
    this.#revision += 1;
    return this.snapshot;
  }

  trim(keep = 0): LogViewerSnapshot {
    if (!Number.isSafeInteger(keep) || keep < 0 || keep > this.#maxEntries) {
      throw new RangeError("keep must be a bounded non-negative integer");
    }
    const remove = Math.max(0, this.#entries.length - keep);
    if (remove === 0) return this.snapshot;
    this.#entries = Object.freeze(this.#entries.slice(remove));
    this.#trimmed += remove;
    this.#preserveAnchor();
    this.#revision += 1;
    return this.snapshot;
  }

  /** Returns a stable anchored window without exposing the retained tail. */
  materialize(limit: number, offset = 0): readonly LogViewerEntry[] {
    const bounded = boundedCount(limit);
    const total = this.#entries.length;
    const anchorIndex =
      !this.#followTail && this.#anchorId === undefined
        ? Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, total - bounded))
        : this.#anchorIndex();
    const start = this.#followTail
      ? Math.max(0, total - bounded)
      : Math.min(anchorIndex ?? 0, Math.max(0, total - bounded));
    const window = this.#entries.slice(start, start + bounded);
    if (!this.#followTail && window[0] !== undefined) this.#anchorId = requiredEntryId(window[0]);
    return Object.freeze(window);
  }

  /** Seed a paused anchor from the caller's offset without changing follow state. */
  anchorAt(limit: number, offset = 0): string | undefined {
    if (this.#anchorId !== undefined) return this.#anchorId;
    const bounded = boundedCount(limit);
    const start = Math.min(
      Math.max(0, Math.trunc(offset)),
      Math.max(0, this.#entries.length - bounded),
    );
    const entry = this.#entries[start];
    this.#anchorId = entry === undefined ? undefined : requiredEntryId(entry);
    return this.#anchorId;
  }

  #anchorIndex(): number | undefined {
    if (this.#anchorId === undefined) return undefined;
    const index = this.#entries.findIndex((entry) => requiredEntryId(entry) === this.#anchorId);
    return index < 0 ? 0 : index;
  }

  #preserveAnchor(): void {
    if (this.#followTail || this.#anchorId === undefined) return;
    if (this.#entries.some((entry) => requiredEntryId(entry) === this.#anchorId)) return;
    this.#anchorId = this.#entries[0] === undefined ? undefined : requiredEntryId(this.#entries[0]);
  }
}

function boundedRetention(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return MAX_LOG_VIEWER_RETENTION;
  return Math.max(1, Math.min(MAX_LOG_VIEWER_RETENTION, value));
}

function boundedCount(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_LOG_VIEWER_MATERIALIZED;
  return Math.max(1, Math.min(MAX_LOG_VIEWER_MATERIALIZED, value));
}

function retainEntries(
  entries: readonly LogViewerEntry[],
  maximum: number,
): { readonly entries: readonly LogViewerEntry[]; readonly trimmed: number } {
  const start = Math.max(0, entries.length - maximum);
  return {
    entries: Object.freeze(entries.slice(start)),
    trimmed: start,
  };
}

function normalizeEntry(entry: LogViewerEntry, fallbackId: UIKey): LogViewerEntry {
  if (entry === null || typeof entry !== "object")
    throw new TypeError("log entry must be an object");
  const source = entry.message ?? entry.text ?? entry.content ?? "";
  if (typeof source !== "string") throw new TypeError("log entry content must be text");
  const bounded = boundedText(source, MAX_LOG_VIEWER_LINE_LENGTH, "");
  const contentKey =
    entry.message !== undefined ? "message" : entry.text !== undefined ? "text" : "content";
  return Object.freeze({
    ...entry,
    id: entry.id ?? fallbackId,
    [contentKey]: bounded,
    ...(entry.timestamp === undefined ? {} : { timestamp: boundedText(entry.timestamp, 128, "") }),
  });
}

function requiredEntryId(entry: LogViewerEntry): string {
  if (entry.id === undefined) throw new Error("log entry requires a stable ID");
  return String(entry.id);
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value ?? fallback;
  if (source.length <= maximum) return source;
  const bounded = source.slice(0, maximum);
  const code = bounded.charCodeAt(bounded.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? bounded.slice(0, -1) : bounded;
}
