import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import { focusRewrittenAtCommit } from "./interaction-publication-state.ts";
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
    // A frame whose focus label came from live focus at commit does not witness what it showed.
    const displayed =
      artifacts === null || focusRewrittenAtCommit(artifacts)
        ? null
        : artifacts.accessibility.focusedNodeId;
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

// A reused node ID is not the same control: its native generation, enclosing focus scopes
// and bound commands must also be unchanged for a delayed key to keep its meaning.
function focusOwner(
  focus: bigint | null,
  artifacts: InputInteractionArtifactSnapshot | null,
  evidence: NativeIdentityIndex,
): string | null {
  if (focus === null || artifacts === null) return null;
  const identity = evidence.byNode.get(focus.toString(10));
  if (identity === undefined) return null;
  const scopes = artifacts.focusScopes
    .filter((scope) => scope.nodeIds.includes(focus))
    .map((scope) => scope.id)
    .toSorted();
  const commands = (artifacts.commandTargets ?? [])
    .filter((target) => target.nodeId === focus)
    .map((target) => `${target.commandId}:${target.actionId.toString(10)}`)
    .toSorted();
  // Keys resolve through bindings, so their routes are part of what the focused control does.
  const bindings = artifacts.bindings
    .filter(
      (binding) =>
        binding.targetId === undefined || binding.targetId === null || binding.targetId === focus,
    )
    .map((binding) =>
      JSON.stringify([
        binding.id,
        binding.actionId?.toString(10) ?? null,
        binding.source,
        binding.focusScopeId ?? null,
        binding.keyboardRoutes ?? null,
      ]),
    )
    .toSorted();
  return JSON.stringify([identity.generation.toString(10), scopes, commands, bindings]);
}
