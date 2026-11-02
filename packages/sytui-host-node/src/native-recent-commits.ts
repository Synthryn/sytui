import type { NativeIdentityIndex } from "./native-interaction-evidence.ts";
import type { NativeCommitKey } from "./native-input-record-route.ts";

const MAX_RECENT_COMMITS = 32;

/** Recently published native commits and the focus each one displayed, newest last. */
export class NativeRecentCommits {
  readonly #entries: { readonly key: string; readonly focus: bigint | null }[] = [];

  record(evidence: NativeIdentityIndex, focus: bigint | null): void {
    const { transaction, sceneRevision, rootEpoch } = evidence.commit;
    this.#entries.push({ key: `${transaction}/${sceneRevision}/${rootEpoch}`, focus });
    if (this.#entries.length > MAX_RECENT_COMMITS) this.#entries.shift();
  }

  /**
   * True when `commit` is a recent publication of this bridge that displayed the focus that is
   * current now. Every frame carries a new root epoch, so recency is the bound, not the root.
   */
  focusUnchangedSince(
    commit: NativeCommitKey,
    current: NativeIdentityIndex | null,
    focus: bigint | null,
  ): boolean {
    if (current === null) return false;
    const key = `${commit.transaction}/${commit.sceneRevision}/${commit.rootEpoch}`;
    return this.#entries.some((entry) => entry.key === key && entry.focus === focus);
  }
}
