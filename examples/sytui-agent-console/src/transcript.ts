/** One streamed transcript row. */
export interface TranscriptEntry {
  readonly id: string;
  readonly content: string;
  readonly kind: "markdown" | "code" | "diff" | "plain";
  readonly role: "system" | "assistant" | "tool" | "error";
  /** The language of a `code` entry. */
  readonly language?: string;
}

export interface TranscriptSnapshot {
  readonly entries: readonly TranscriptEntry[];
  /** Older entries evicted to stay inside the entry and byte limits. */
  readonly trimmed: number;
  readonly bytes: number;
  readonly maxBytes: number;
}

export interface TranscriptLimits {
  readonly maxEntries: number;
  readonly maxBytes: number;
}

/**
 * The bounded log behind the transcript. It keeps the newest entries inside both limits and counts
 * what it evicted; `subscribe` fires once per accepted append.
 */
export class TranscriptStore {
  readonly #limits: TranscriptLimits;
  readonly #listeners = new Set<() => void>();
  #entries: TranscriptEntry[];
  #sizes: number[];
  #trimmed = 0;
  #bytes = 0;
  #disposed = false;
  #snapshot: TranscriptSnapshot;

  constructor(initial: readonly TranscriptEntry[], limits: TranscriptLimits) {
    this.#limits = limits;
    this.#entries = [];
    this.#sizes = [];
    this.#snapshot = this.#capture();
    this.#add(initial);
  }

  get snapshot(): TranscriptSnapshot {
    return this.#snapshot;
  }

  /** Append and evict; false after `dispose` or for an entry no limit could ever hold. */
  append(entries: readonly TranscriptEntry[]): boolean {
    if (this.#disposed || entries.length === 0) return false;
    if (entries.some((entry) => byteSize(entry) > this.#limits.maxBytes)) return false;
    this.#add(entries);
    for (const listener of Array.from(this.#listeners)) listener();
    return true;
  }

  subscribe(listener: () => void): () => void {
    if (this.#disposed) return () => undefined;
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  dispose(): void {
    this.#disposed = true;
    this.#listeners.clear();
  }

  #add(entries: readonly TranscriptEntry[]): void {
    for (const entry of entries) {
      const size = byteSize(entry);
      this.#entries.push(entry);
      this.#sizes.push(size);
      this.#bytes += size;
    }
    let evict = 0;
    while (
      this.#entries.length - evict > this.#limits.maxEntries ||
      this.#bytes > this.#limits.maxBytes
    ) {
      this.#bytes -= this.#sizes[evict] ?? 0;
      evict += 1;
    }
    if (evict > 0) {
      this.#entries.splice(0, evict);
      this.#sizes.splice(0, evict);
      this.#trimmed += evict;
    }
    this.#snapshot = this.#capture();
  }

  #capture(): TranscriptSnapshot {
    return Object.freeze({
      entries: Object.freeze([...this.#entries]),
      trimmed: this.#trimmed,
      bytes: this.#bytes,
      maxBytes: this.#limits.maxBytes,
    });
  }
}

const encoder = new TextEncoder();

function byteSize(entry: TranscriptEntry): number {
  return encoder.encode(entry.content).length;
}
