/**
 * The last few results of a pure derivation, found by comparing their identity-keyed inputs.
 * Publication alternates between a few stable input sets (committed and pending artifacts), so a
 * single remembered entry would miss on every call.
 */
export class RecentMemo<Entry> {
  readonly #entries: Entry[] = [];
  readonly #capacity: number;

  constructor(capacity: number) {
    this.#capacity = capacity;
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
    if (this.#entries.length > this.#capacity) this.#entries.shift();
  }
}
