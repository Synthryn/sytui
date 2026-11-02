import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import type { NativeIdentityIndex } from "./native-interaction-evidence.ts";
import type { NativeCommitKey } from "./native-input-record-route.ts";

const MAX_RECENT_COMMITS = 32;

interface RecentCommit {
  readonly key: string;
  readonly focus: bigint | null;
  readonly owner: string | null;
}

/**
 * Recently published native commits with the focus each frame displayed and what that focus
 * would act on, newest last. A keystroke read under one of these frames may still route after
 * newer frames publish, but only to the same focused control with the same commands.
 */
export class NativeRecentCommits {
  readonly #entries: RecentCommit[] = [];

  record(evidence: NativeIdentityIndex, artifacts: InputInteractionArtifactSnapshot | null): void {
    const { transaction, sceneRevision, rootEpoch } = evidence.commit;
    const displayed = artifacts?.accessibility.focusedNodeId ?? null;
    const focus = displayed === null ? null : BigInt(displayed);
    this.#entries.push({
      key: `${transaction}/${sceneRevision}/${rootEpoch}`,
      focus,
      owner: focusOwner(focus, artifacts, evidence),
    });
    if (this.#entries.length > MAX_RECENT_COMMITS) this.#entries.shift();
  }

  /** True when `commit` displayed the live focus and that control still owns the same commands. */
  focusUnchangedSince(
    commit: NativeCommitKey,
    focus: bigint | null,
    artifacts: InputInteractionArtifactSnapshot | null,
    evidence: NativeIdentityIndex | null,
  ): boolean {
    if (focus === null || artifacts === null || evidence === null) return false;
    const key = commitKey(commit);
    const earlier = this.#entries.find((entry) => entry.key === key);
    return (
      earlier !== undefined &&
      earlier.focus === focus &&
      earlier.owner !== null &&
      earlier.owner === focusOwner(focus, artifacts, evidence)
    );
  }
}

function commitKey(commit: NativeCommitKey): string {
  return `${commit.transaction}/${commit.sceneRevision}/${commit.rootEpoch}`;
}

// A delayed key keeps its meaning only if nothing that decides keyboard routing changed:
// the focused node's native generation, focus order and scopes, every binding and command
// target, and every target's focusability and eligibility. Geometry and text are excluded,
// since streamed content moves and rewrites them without changing what a key does.
function focusOwner(
  focus: bigint | null,
  artifacts: InputInteractionArtifactSnapshot | null,
  evidence: NativeIdentityIndex,
): string | null {
  if (focus === null || artifacts === null) return null;
  const identity = evidence.byNode.get(focus.toString(10));
  if (identity === undefined) return null;
  return JSON.stringify(
    [
      identity.generation,
      artifacts.focusOrder,
      artifacts.focusScopes,
      artifacts.bindings,
      artifacts.commandTargets ?? null,
      artifacts.targets.map((target) => [
        target.nodeId,
        target.parentId,
        target.layer,
        target.visible,
        target.pointerEvents,
        target.focusable,
        target.pointerFocus ?? null,
        target.disabled,
      ]),
    ],
    (_key, value: unknown) =>
      typeof value === "bigint"
        ? value.toString(10)
        : typeof value === "function"
          ? `fn:${functionIdentity(value)}`
          : value,
  );
}

// Predicates decide eligibility but cannot be compared by value: a replaced function counts as
// a routing change, so the digest names each function by its identity.
const functionIdentities = new WeakMap<object, number>();
let nextFunctionIdentity = 1;

function functionIdentity(value: object): number {
  let identity = functionIdentities.get(value);
  if (identity === undefined) {
    identity = nextFunctionIdentity++;
    functionIdentities.set(value, identity);
  }
  return identity;
}
