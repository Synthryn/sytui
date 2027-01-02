/**
 * The results of the last few inputs. Publication alternates between a few stable input sets
 * (committed and pending artifacts), so a single remembered entry would miss on every call. They are
 * of different kinds, and only an entry of the same kind is of use for the next one: the newest of
 * each kind stays however many of another follow it.
 */
export class RecentMemo<Entry> {
  readonly #entries: Entry[] = [];
  readonly #capacity: number;
  readonly #kind: (entry: Entry) => unknown;

  /** `capacity` is more than there are kinds. */
  constructor(capacity: number, kind: (entry: Entry) => unknown) {
    this.#capacity = capacity;
    this.#kind = kind;
  }

  find(matches: (entry: Entry) => boolean): Entry | undefined {
    return this.#entries.find(matches);
  }

  /** The remembered entries, newest last. */
  entries(): readonly Entry[] {
    return this.#entries;
  }

  remember(entry: Entry): void {
    this.#entries.push(entry);
    if (this.#entries.length <= this.#capacity) return;
    const kinds = this.#entries.map(this.#kind);
    const oldest = kinds.findIndex((kind, at) => kinds.lastIndexOf(kind) !== at);
    this.#entries.splice(Math.max(oldest, 0), 1);
  }
}
