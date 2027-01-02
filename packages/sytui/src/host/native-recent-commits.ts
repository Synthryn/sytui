import type { InputInteractionHost } from "./interaction-host.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import { isFocusedTextInput } from "./interaction-event-normalization.ts";
import type { NativeIdentityIndex } from "./native-interaction-evidence.ts";
import type { NativeCommitKey } from "./native-input-record-route.ts";
import { artifactTarget } from "./native-modal-scope.ts";

const MAX_RECENT_COMMITS = 32;
/** Newest commits whose frame a click or targeted keystroke may still have been aimed at. */
const MAX_TARGET_COMMITS = 8;

interface RecentCommit {
  readonly key: string;
  readonly transaction: bigint;
  readonly focus: bigint | null;
  readonly control: string | null;
  readonly commands: string | null;
  /** The displayed frame's targets, kept only for the newest target-eligible commits. */
  frame?: Readonly<{
    artifacts: InputInteractionArtifactSnapshot | null;
    evidence: NativeIdentityIndex;
  }>;
}

/**
 * Recently published native commits with the focus each frame displayed and what that focus
 * would act on, newest last. A keystroke read under one of these frames may still route after
 * newer frames publish, but only to the same focused control with the same commands.
 */
export class NativeRecentCommits {
  #routedAdmission = -1n;
  readonly #entries: RecentCommit[] = [];

  record(evidence: NativeIdentityIndex, artifacts: InputInteractionArtifactSnapshot | null): void {
    const { transaction, sceneRevision, rootEpoch } = evidence.commit;
    const displayed = artifacts?.accessibility.focusedNodeId ?? null;
    const focus = displayed === null ? null : BigInt(displayed);
    this.#entries.push({
      key: `${transaction}/${sceneRevision}/${rootEpoch}`,
      transaction: BigInt(transaction),
      focus,
      control: focusedControl(focus, artifacts, evidence),
      commands:
        focus === null || artifacts === null
          ? unfocusedRouting(artifacts)
          : focusedCommands(focus, artifacts, evidence),
      frame: { artifacts, evidence },
    });
    if (this.#entries.length > MAX_RECENT_COMMITS) this.#entries.shift();
    const expired = this.#entries.at(-MAX_TARGET_COMMITS - 1);
    if (expired !== undefined) delete expired.frame;
  }

  // A frame can be replaced before it is published: input read under it was aimed at the frame
  // published before. Input older than every remembered frame, or ahead of all, has none.
  #shown(commit: NativeCommitKey): RecentCommit | undefined {
    const key = commitKey(commit);
    const exact = this.#entries.find((entry) => entry.key === key);
    const newest = this.#entries.at(-1);
    const transaction = BigInt(commit.transaction);
    if (exact !== undefined || newest === undefined || transaction >= newest.transaction)
      return exact;
    return this.#entries.findLast((entry) => entry.transaction < transaction);
  }

  /**
   * True when `commit` is a recent frame and every node an input resolved to there (a click's
   * target and owner, or a keystroke's target) is the same control with the same commands now.
   * Frames publish continuously, so input read under one frame may route after the next; it
   * still acts on what the user aimed at.
   */
  targetsUnchangedSince(
    commit: NativeCommitKey,
    nodes: readonly bigint[],
    artifacts: InputInteractionArtifactSnapshot | null,
    evidence: NativeIdentityIndex | null,
  ): boolean {
    if (artifacts === null || evidence === null) return false;
    const frame = this.#shown(commit)?.frame;
    if (frame === undefined || frame.artifacts === null) return false;
    const shown = frame.artifacts;
    return nodes.every((node) => {
      const control = focusedControl(node, shown, frame.evidence);
      return (
        control !== null &&
        control === focusedControl(node, artifacts, evidence) &&
        focusedCommands(node, shown, frame.evidence) === focusedCommands(node, artifacts, evidence)
      );
    });
  }

  /**
   * True when `commit` displayed the live focus and that control is unchanged. Text and paste
   * into a focused text input are inserted by it; anything else (keys, or text replayed as keys
   * on another control) can run commands, so their routing must also match. With nothing
   * focused then and now, only the global routing has to match.
   */
  focusUnchangedSince(
    commit: NativeCommitKey,
    insertion: boolean,
    focus: bigint | null,
    artifacts: InputInteractionArtifactSnapshot | null,
    evidence: NativeIdentityIndex | null,
  ): boolean {
    if (artifacts === null || evidence === null) return false;
    const earlier = this.#shown(commit);
    if (earlier === undefined || earlier.focus !== focus) return false;
    if (focus === null)
      return earlier.commands !== null && earlier.commands === unfocusedRouting(artifacts);
    if (earlier.control === null) return false;
    if (earlier.control !== focusedControl(focus, artifacts, evidence)) return false;
    if (insertion && isFocusedTextInput(artifacts, focus)) return true;
    return earlier.commands === focusedCommands(focus, artifacts, evidence);
  }

  /** Records that a key admitted under `admission` reached its handler. */
  noteInputRouted(admission: string): void {
    this.#routedAdmission = BigInt(admission);
  }

  resetRoutedInput(): void {
    this.#routedAdmission = -1n;
  }

  /**
   * True when a key admitted under `commit` was typed after a key already routed (admissions
   * never go backwards), and both that frame and the current one have a focused control: the
   * earlier key moved the focus (a Calendar month remounts its cells) while this one waited, so
   * the new control is the target.
   */
  followsRoutedInput(
    commit: NativeCommitKey,
    interaction: InputInteractionHost,
    evidence: NativeIdentityIndex | null,
  ): boolean {
    const focus = interaction.snapshot.focusedNodeId;
    const artifacts = interaction.artifacts;
    if (evidence === null || evidence.commit.rootEpoch !== commit.rootEpoch) return false;
    if (this.#routedAdmission < 0n || BigInt(commit.transaction) < this.#routedAdmission)
      return false;
    const earlier = this.#shown(commit);
    return (
      earlier !== undefined &&
      earlier.control !== null &&
      focusedControl(focus, artifacts, evidence) !== null
    );
  }
}

function commitKey(commit: NativeCommitKey): string {
  return `${commit.transaction}/${commit.sceneRevision}/${commit.rootEpoch}`;
}

/** What was read of single nodes in a snapshot, which never changes: a new frame brings a new one. */
interface KnownNodes {
  readonly evidence: NativeIdentityIndex;
  readonly controls: Map<bigint, string | null>;
  readonly commands: Map<bigint, string>;
}

// Each event of a read asks several times about the same few nodes, and each answer takes a
// search through all nodes and commands of two frames.
const knownNodes = new WeakMap<InputInteractionArtifactSnapshot, KnownNodes>();

function knownNodesOf(
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeIdentityIndex,
): KnownNodes {
  let known = knownNodes.get(artifacts);
  if (known?.evidence !== evidence) {
    known = { evidence, controls: new Map(), commands: new Map() };
    knownNodes.set(artifacts, known);
  }
  return known;
}

// The focused control is the same one only if its native generation, its target flags and
// the focus scopes containing it are unchanged; streamed content adds and moves other nodes
// every frame, so the rest of the scene is deliberately not compared.
function focusedControl(
  focus: bigint | null,
  artifacts: InputInteractionArtifactSnapshot | null,
  evidence: NativeIdentityIndex,
): string | null {
  if (focus === null || artifacts === null) return null;
  const { controls } = knownNodesOf(artifacts, evidence);
  let control = controls.get(focus);
  if (control === undefined) {
    control = readControl(focus, artifacts, evidence);
    controls.set(focus, control);
  }
  return control;
}

function readControl(
  focus: bigint,
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeIdentityIndex,
): string | null {
  const node = focus.toString(10);
  const identity = evidence.byNode.get(node);
  const target = artifactTarget(artifacts, node);
  if (identity === undefined || target === undefined) return null;
  return digest([
    identity.generation,
    target,
    isFocusedTextInput(artifacts, focus),
    artifacts.focusScopes.filter((scope) => scope.nodeIds.includes(focus)),
  ]);
}

// A key does the same thing only if the commands targeting the focused control and every
// binding that can act on it (eligibility, routes and predicates included) are unchanged.
function focusedCommands(
  focus: bigint,
  artifacts: InputInteractionArtifactSnapshot,
  evidence: NativeIdentityIndex,
): string {
  const { commands } = knownNodesOf(artifacts, evidence);
  let acting = commands.get(focus);
  if (acting === undefined) {
    acting = readCommands(focus, artifacts);
    commands.set(focus, acting);
  }
  return acting;
}

function readCommands(focus: bigint, artifacts: InputInteractionArtifactSnapshot): string {
  return digest([
    (artifacts.commandTargets ?? []).filter((command) => command.nodeId === focus),
    artifacts.bindings.filter(
      (binding) =>
        binding.targetId === undefined || binding.targetId === null || binding.targetId === focus,
    ),
  ]);
}

// With nothing focused a key reaches only untargeted bindings, under any open modal.
function unfocusedRouting(artifacts: InputInteractionArtifactSnapshot | null): string | null {
  if (artifacts === null) return null;
  return digest([
    artifacts.bindings.filter(
      (binding) => binding.targetId === undefined || binding.targetId === null,
    ),
    artifacts.focusScopes.filter((scope) => scope.modal === true),
  ]);
}

function digest(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    typeof part === "bigint"
      ? part.toString(10)
      : typeof part === "function"
        ? `fn:${functionIdentity(part)}`
        : part,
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
