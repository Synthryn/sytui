import { predictedInitialFocus } from "./host/initial-focus.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeStyleStateEvidence,
  NativeTargetBinding,
} from "./host/index.ts";
import {
  cloneNativeSnapshot,
  editNativeSnapshot,
  sameNativeData,
} from "./host/native-input-publication-private.ts";
import {
  incrementalIndex,
  positionIndex,
  type PositionIndex,
} from "./runtime/incremental-index.ts";
import type { DirectStyleEvidence, StyleEvidenceMap } from "./react/index.ts";
import { alsoReplacing, isSame, listEdit, type ListEdit } from "./runtime/list-edit.ts";
import type { DirectStyleNodes } from "./direct-event-types.ts";

// One-entry memo keyed by the identity of its inputs, so it is correct for every app sharing it.
let predictedMemo: {
  readonly artifacts: Pick<
    InputInteractionArtifactSnapshot,
    "focusOrder" | "focusScopes" | "targets"
  >;
  readonly defaultTarget: bigint | null;
  readonly result: bigint | null;
} | null = null;

/**
 * `predictedInitialFocus`, remembered for the artifact arrays it read: every frame of an
 * unfocused app asks again, and an unchanged scene shares those arrays between frames.
 */
export function predictedFocus(
  artifacts: Pick<InputInteractionArtifactSnapshot, "focusOrder" | "focusScopes" | "targets">,
  defaultTarget: bigint | null,
): bigint | null {
  const memo = predictedMemo;
  if (
    memo !== null &&
    memo.defaultTarget === defaultTarget &&
    memo.artifacts.targets === artifacts.targets &&
    memo.artifacts.focusOrder === artifacts.focusOrder &&
    memo.artifacts.focusScopes === artifacts.focusScopes
  ) {
    return memo.result;
  }
  const result = predictedInitialFocus(artifacts, defaultTarget);
  predictedMemo = {
    artifacts: {
      targets: artifacts.targets,
      focusOrder: artifacts.focusOrder,
      focusScopes: artifacts.focusScopes,
    },
    defaultTarget,
    result,
  };
  return result;
}

type ParentEntries = InputInteractionArtifactSnapshot["parents"];

/** The parent of every node: each parent list is indexed from the last one's index. */
const parentsOf = incrementalIndex(
  (entry: ParentEntries[number]) => entry.childId,
  (entry) => entry.parentId,
  false,
);

/**
 * Publication focuses the first focusable control when nothing is focused yet; the first tree is
 * styled for it (`focus:` and `focus-within:`) so the focus move needs no second frame.
 */
function withInitialFocus(
  nodes: DirectStyleNodes,
  artifacts: InputInteractionArtifactSnapshot,
  defaultFocusTarget: bigint | null,
): DirectStyleNodes {
  if (nodes.focused !== null) return nodes;
  const predicted = predictedFocus(artifacts, defaultFocusTarget);
  if (predicted === null) return nodes;
  const parents = parentsOf(artifacts.parents);
  const focusWithin: bigint[] = [];
  const seen = new Set<bigint>();
  for (
    let at: bigint | null = predicted;
    at !== null && !seen.has(at);
    at = parents.get(at) ?? null
  ) {
    seen.add(at);
    focusWithin.push(at);
  }
  return { ...nodes, focused: predicted, focusWithin };
}

/** The attribute and marker evidence of one node, in the host's transport shape. */
function markers(evidence: DirectStyleEvidence): Partial<NativeStyleStateEvidence> {
  return {
    ...(evidence.aria.length === 0 ? {} : { aria: evidence.aria }),
    ...(evidence.data.length === 0 ? {} : { dataStates: evidence.data }),
    ...(evidence.groups.length === 0 ? {} : { groups: evidence.groups }),
    ...(evidence.peers.length === 0 ? {} : { peers: evidence.peers }),
    ...(evidence.dir === undefined ? {} : { dir: evidence.dir }),
    ...(evidence.checked === undefined ? {} : { checked: evidence.checked }),
    ...(evidence.expanded === undefined ? {} : { expanded: evidence.expanded }),
    ...(evidence.disabled === true ? { disabled: true } : {}),
    ...(evidence.container === null ? {} : { container: evidence.container }),
  };
}

/** `aria-checked`/`aria-expanded` of "true" also drive the `checked`/`expanded` states. */
function ariaTrue(evidence: DirectStyleEvidence | undefined, key: string): boolean {
  return evidence?.aria.some((entry) => entry.key === key && entry.value === "true") === true;
}

/** The hit node and its ancestors: like CSS `:hover`, every element under the pointer is hovered. */
export function hoverChain(
  hit: bigint | null,
  artifacts: InputInteractionArtifactSnapshot,
): ReadonlySet<string> {
  const parents = parentsOf(artifacts.parents);
  const chain = new Set<string>();
  for (let at = hit; at !== null && !chain.has(at.toString(10)); at = parents.get(at) ?? null) {
    chain.add(at.toString(10));
  }
  return chain;
}

type AccessibilityState =
  InputInteractionArtifactSnapshot["accessibility"]["nodes"][number]["state"];

const flagsByNode = incrementalIndex(
  (node: AccessibilityNodes[number]) => node.id,
  (node) => node.state,
  false,
);

const bindingsByNode = positionIndex(
  (bindings: readonly NativeTargetBinding[], position) => bindings[position],
  (binding) => binding.nativeNode,
  true,
);

/** Who has focus, hover and the press in one frame. */
interface Pointed {
  readonly nodes: DirectStyleNodes;
  readonly focused: string | null;
  readonly hovered: ReadonlySet<string>;
  readonly active: string | undefined;
}

/** What every node's style state reads besides the node's own binding and markers. */
interface StyleBuild extends Pointed {
  readonly flags: ReadonlyMap<string, AccessibilityState>;
  /** Every live node has an entry. */
  readonly alive: ReadonlyMap<bigint, bigint | null>;
  readonly bound: PositionIndex<NativeTargetBinding, string>;
}

function styleBuild(
  bindings: readonly NativeTargetBinding[],
  artifacts: InputInteractionArtifactSnapshot,
  styleNodes: DirectStyleNodes,
  defaultFocusTarget: bigint | null,
): StyleBuild {
  const nodes = withInitialFocus(styleNodes, artifacts, defaultFocusTarget);
  return {
    nodes,
    focused: nodes.focused?.toString(10) ?? null,
    hovered: hoverChain(nodes.hovered, artifacts),
    active: nodes.active?.toString(10),
    flags: flagsByNode(artifacts.accessibility.nodes),
    alive: parentsOf(artifacts.parents),
    bound: bindingsByNode(bindings),
  };
}

/** Only set states are sent. */
function boundState(
  build: StyleBuild,
  binding: NativeTargetBinding,
  markered: DirectStyleEvidence | undefined,
): NativeStyleStateEvidence {
  const { nodes, focused, hovered, active } = build;
  const flags = build.flags.get(binding.publicNode);
  const within = nodes.focusWithin?.includes(BigInt(binding.nativeNode)) ?? false;
  return {
    node: binding.nativeNode,
    generation: binding.generation,
    focus: binding.nativeNode === focused,
    focusVisible: binding.nativeNode === focused && nodes.focusVisible === true,
    focusWithin: within,
    ...(hovered.has(binding.publicNode) ? { hover: true } : {}),
    ...(binding.publicNode === active ? { active: true } : {}),
    ...(flags?.selected === true ? { selected: true } : {}),
    ...(flags?.disabled === true ? { disabled: true } : {}),
    ...(flags?.checked === true || ariaTrue(markered, "checked") ? { checked: true } : {}),
    ...(flags?.expanded === true || ariaTrue(markered, "expanded") ? { expanded: true } : {}),
    ...(markered === undefined ? {} : markers(markered)),
  };
}

/**
 * The state of a live node that carries evidence but no binding: the frame being committed may
 * predate nodes the evidence names.
 */
function unboundState(
  build: StyleBuild,
  node: bigint,
  markered: DirectStyleEvidence,
  generationOf: (node: bigint) => bigint,
): NativeStyleStateEvidence | undefined {
  const id = node.toString(10);
  if (build.bound.has(id) || !build.alive.has(node)) return undefined;
  return {
    node: id,
    generation: generationOf(node).toString(10),
    focusWithin: build.nodes.focusWithin?.includes(node) ?? false,
    ...markers(markered),
  };
}

/** The states of live nodes that own focus but have neither a binding nor evidence of their own. */
function focusOnlyStates(
  build: StyleBuild,
  withEvidence: ReadonlyMap<string, unknown>,
  generationOf: (node: bigint) => bigint,
): NativeStyleStateEvidence[] {
  const states: NativeStyleStateEvidence[] = [];
  for (const node of build.nodes.focusWithin ?? []) {
    const id = node.toString(10);
    if (!build.bound.has(id) && !withEvidence.has(id) && build.alive.has(node)) {
      states.push({ node: id, generation: generationOf(node).toString(10), focusWithin: true });
    }
  }
  return states;
}

interface StyleInputs {
  readonly bindings: readonly NativeTargetBinding[];
  readonly accessibilityNodes: InputInteractionArtifactSnapshot["accessibility"]["nodes"];
  readonly focusOrder: InputInteractionArtifactSnapshot["focusOrder"];
  readonly focusScopes: InputInteractionArtifactSnapshot["focusScopes"];
  readonly parents: InputInteractionArtifactSnapshot["parents"];
  readonly defaultFocusTarget: bigint | null;
  /** The map the states were built from; its journal says what changed since. */
  readonly evidence: StyleEvidenceMap;
  readonly nodes: DirectStyleNodes;
}

/** How the lists the states are built from came from those of the last build. */
interface StyleEdits {
  readonly bindings: ListEdit;
  readonly parents: ListEdit;
  readonly flags: ListEdit;
}

function styleEdits(previous: StyleInputs, next: StyleInputs): StyleEdits | undefined {
  const bindings = listEdit(next.bindings, previous.bindings);
  const parents = listEdit(next.parents, previous.parents);
  const flags = listEdit(next.accessibilityNodes, previous.accessibilityNodes);
  return bindings === undefined || parents === undefined || flags === undefined
    ? undefined
    : { bindings, parents, flags };
}

/** Whether focus, hover and the press are where they were, and what predicts a first focus too. */
function samePointed(before: StyleInputs, after: StyleInputs, { parents }: StyleEdits): boolean {
  return (
    isSame(parents) &&
    before.focusOrder === after.focusOrder &&
    before.focusScopes === after.focusScopes &&
    before.defaultFocusTarget === after.defaultFocusTarget &&
    before.nodes.focused === after.nodes.focused &&
    before.nodes.hovered === after.nodes.hovered &&
    before.nodes.active === after.nodes.active &&
    before.nodes.focusVisible === after.nodes.focusVisible &&
    sameNodes(before.nodes.focusWithin, after.nodes.focusWithin)
  );
}

type AccessibilityNodes = StyleInputs["accessibilityNodes"];

/** The entries an edit took out of `before` and put into `after`. */
const editedEntries = <Entry>(
  before: readonly Entry[],
  after: readonly Entry[],
  { gone, fresh }: ListEdit,
): readonly Entry[] => [
  ...gone.flatMap((position) => before[position] ?? []),
  ...fresh.flatMap((position) => after[position] ?? []),
];

/** Adds the members only one of the two collections has. */
function addMoved<T>(before: Iterable<T>, after: Iterable<T>, add: (member: T) => void): void {
  const left = new Set(before);
  const right = new Set(after);
  for (const member of left) if (!right.has(member)) add(member);
  for (const member of right) if (!left.has(member)) add(member);
}

/** Adds the nodes focus, hover and the press moved between. */
function addPointedMoves(before: Pointed, after: Pointed, moved: Set<bigint>): void {
  for (const { nodes } of [before, after]) {
    for (const node of [nodes.focused, nodes.active]) {
      if (node !== null && node !== undefined) moved.add(node);
    }
  }
  addMoved(before.hovered, after.hovered, (id) => moved.add(BigInt(id)));
  addMoved(before.nodes.focusWithin ?? [], after.nodes.focusWithin ?? [], (node) =>
    moved.add(node),
  );
}

function sameNodes(
  left: readonly bigint[] | undefined,
  right: readonly bigint[] | undefined,
): boolean {
  if (left === right) return true;
  return (
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((node, index) => node === right[index])
  );
}

/**
 * The native commit context's target bindings and style states for the direct path, rebuilt only
 * when their inputs changed. Entries are detached, frozen and shared between rebuilds, so
 * later clones of the context reuse them and the native session receives only what differs.
 */
export class DirectContextCache {
  #targets: InputInteractionArtifactSnapshot["targets"] | null = null;
  #bindings: readonly NativeTargetBinding[] = [];
  #inputs: StyleInputs | null = null;
  #pointed: Pointed | null = null;
  #styles: readonly NativeStyleStateEvidence[] = [];
  #styleByNode = new Map<string, NativeStyleStateEvidence>();
  /** The entries after the bound ones that come from evidence, in the evidence map's order. */
  #unbound = new Map<string, NativeStyleStateEvidence>();
  /** The entries after those: nodes that own focus and nothing else. */
  #focusOnly: readonly NativeStyleStateEvidence[] = [];

  /**
   * One binding per interaction target; a direct node's public and native ids coincide, and its
   * generation stays, so a target that stays keeps its binding.
   */
  bindings(
    artifacts: InputInteractionArtifactSnapshot,
    generationOf: (node: bigint) => bigint,
  ): readonly NativeTargetBinding[] {
    const { targets } = artifacts;
    if (this.#targets === targets) return this.#bindings;
    const known = bindingsByNode(this.#bindings);
    const bindingOf = ({ nodeId }: (typeof targets)[number]): NativeTargetBinding => {
      const node = nodeId.toString(10);
      const generation = generationOf(nodeId).toString(10);
      const held = known.get(node);
      return held?.generation === generation
        ? held
        : cloneNativeSnapshot({ publicNode: node, nativeNode: node, generation });
    };
    const edit = this.#targets === null ? undefined : listEdit(targets, this.#targets);
    this.#bindings =
      edit === undefined
        ? cloneNativeSnapshot(targets.map(bindingOf))
        : editNativeSnapshot(
            this.#bindings,
            edit,
            edit.fresh.flatMap((position) => {
              const target = targets[position];
              return target === undefined ? [] : bindingOf(target);
            }),
          );
    this.#targets = targets;
    return this.#bindings;
  }

  styleStates(
    bindings: readonly NativeTargetBinding[],
    artifacts: InputInteractionArtifactSnapshot,
    nodes: DirectStyleNodes,
    evidence: StyleEvidenceMap,
    generationOf: (node: bigint) => bigint,
    defaultFocusTarget: bigint | null,
  ): readonly NativeStyleStateEvidence[] {
    const inputs: StyleInputs = {
      bindings,
      accessibilityNodes: artifacts.accessibility.nodes,
      focusOrder: artifacts.focusOrder,
      focusScopes: artifacts.focusScopes,
      parents: artifacts.parents,
      defaultFocusTarget,
      evidence,
      nodes,
    };
    // Every call takes the journal, so it always starts at the states last returned.
    const changes = evidence.takeChanges();
    const known = this.#inputs;
    this.#inputs = inputs;
    if (
      known !== null &&
      known.evidence === evidence &&
      changes !== null &&
      this.#patch(known, inputs, artifacts, this.#replay(changes), generationOf)
    ) {
      return this.#styles;
    }
    this.#rebuild(bindings, artifacts, nodes, evidence, generationOf, defaultFocusTarget);
    return this.#styles;
  }

  #entry(state: NativeStyleStateEvidence): NativeStyleStateEvidence {
    const known = this.#styleByNode.get(state.node);
    return known !== undefined && sameNativeData(known, state) ? known : cloneNativeSnapshot(state);
  }

  #rebuild(
    bindings: readonly NativeTargetBinding[],
    artifacts: InputInteractionArtifactSnapshot,
    nodes: DirectStyleNodes,
    evidence: StyleEvidenceMap,
    generationOf: (node: bigint) => bigint,
    defaultFocusTarget: bigint | null,
  ): void {
    const build = styleBuild(bindings, artifacts, nodes, defaultFocusTarget);
    const byNode = new Map<string, NativeStyleStateEvidence>();
    const keep = (state: NativeStyleStateEvidence): NativeStyleStateEvidence => {
      const entry = this.#entry(state);
      byNode.set(state.node, entry);
      return entry;
    };
    const head = bindings.map((binding) =>
      keep(boundState(build, binding, evidence.get(BigInt(binding.nativeNode)))),
    );
    const unbound = new Map<string, NativeStyleStateEvidence>();
    for (const [node, markered] of evidence) {
      const state = unboundState(build, node, markered, generationOf);
      if (state !== undefined) unbound.set(state.node, keep(state));
    }
    const focusOnly = focusOnlyStates(build, unbound, generationOf).map(keep);
    this.#styles = cloneNativeSnapshot([...head, ...unbound.values(), ...focusOnly]);
    this.#styleByNode = byNode;
    this.#unbound = unbound;
    this.#focusOnly = focusOnly;
    // A binding list that names a node twice has no single position to patch.
    this.#pointed = build.bound.size === bindings.length ? pointedOf(build) : null;
  }

  /**
   * The nodes a journal names, in the order the evidence map now holds the unbound ones: an entry
   * that was removed and set again moved to the end.
   */
  #replay(changes: readonly (readonly [bigint, boolean])[]): Set<bigint> {
    const nodes = new Set<bigint>();
    const removed = new Set<bigint>();
    for (const [node, gone] of changes) {
      if (gone || removed.has(node)) nodes.delete(node);
      nodes.add(node);
      if (gone) {
        removed.add(node);
        this.#unbound.delete(node.toString(10));
      } else removed.delete(node);
    }
    return nodes;
  }

  /**
   * Re-derives the entries of the nodes in `moved` (their evidence changed), of those that came,
   * and of those whose flags, hover, focus or press differ between the two inputs, in the order a
   * fresh build gives them. False when a full rebuild is needed.
   */
  #patch(
    known: StyleInputs,
    next: StyleInputs,
    artifacts: InputInteractionArtifactSnapshot,
    moved: Set<bigint>,
    generationOf: (node: bigint) => bigint,
  ): boolean {
    const pointed = this.#pointed;
    const edits = styleEdits(known, next);
    if (pointed === null || edits === undefined) return false;
    const build = styleBuild(next.bindings, artifacts, next.nodes, next.defaultFocusTarget);
    const bound = next.bindings.length;
    if (build.bound.size !== bound) return false;
    for (const { id } of editedEntries(
      known.accessibilityNodes,
      next.accessibilityNodes,
      edits.flags,
    )) {
      moved.add(BigInt(id));
    }
    if (!samePointed(known, next, edits)) addPointedMoves(pointed, build, moved);
    const resettled = new Set([
      ...editedEntries(known.parents, next.parents, edits.parents).map(({ childId }) => childId),
      ...editedEntries(known.bindings, next.bindings, edits.bindings).map(({ nativeNode }) =>
        BigInt(nativeNode),
      ),
    ]);
    // Evidence that only now belongs to a live node without a binding has its place among the
    // others in the evidence map's order.
    for (const node of resettled) {
      const id = node.toString(10);
      const loose = !build.bound.has(id) && build.alive.has(node) && next.evidence.has(node);
      if (loose && !this.#unbound.has(id)) return false;
      moved.add(node);
    }
    this.#pointed = pointedOf(build);
    if (moved.size === 0) return true;
    if (moved.size * 4 > bound) return false;
    const before = this.#styles;
    const entries = this.#derive(build, moved, next, generationOf);
    const tail = this.#deriveTail(build, generationOf);
    // Entries are shared records, so a patch that changed none keeps the array the session has.
    const replaced = [...entries.keys()].toSorted((a, b) => a - b);
    const edit = alsoReplacing(edits.bindings, replaced);
    const end = known.bindings.length;
    const tailStays =
      before.length === end + tail.length && tail.every((entry, at) => entry === before[end + at]);
    const styled = edit.fresh.flatMap((position) => entries.get(position) ?? []);
    this.#styles = editNativeSnapshot(
      before,
      tailStays
        ? edit
        : {
            gone: [
              ...edit.gone,
              ...Array.from({ length: before.length - end }, (_, at) => end + at),
            ],
            fresh: [...edit.fresh, ...tail.map((_, at) => bound + at)],
          },
      tailStays ? styled : [...styled, ...tail],
    );
    return true;
  }

  /** The new entries of the `moved` nodes by the position of their binding; the unbound are kept aside. */
  #derive(
    build: StyleBuild,
    moved: ReadonlySet<bigint>,
    { bindings, evidence }: StyleInputs,
    generationOf: (node: bigint) => bigint,
  ): ReadonlyMap<number, NativeStyleStateEvidence> {
    const entries = new Map<number, NativeStyleStateEvidence>();
    for (const node of moved) {
      const id = node.toString(10);
      const markered = evidence.get(node);
      const position = build.bound.positionOf(id);
      const binding = position === undefined ? undefined : bindings[position];
      if (position !== undefined && binding !== undefined) {
        const entry = this.#entry(boundState(build, binding, markered));
        this.#styleByNode.set(id, entry);
        this.#unbound.delete(id);
        entries.set(position, entry);
        continue;
      }
      const state = markered && unboundState(build, node, markered, generationOf);
      if (state) {
        const entry = this.#entry(state);
        this.#styleByNode.set(id, entry);
        this.#unbound.set(id, entry);
      } else {
        this.#styleByNode.delete(id);
        this.#unbound.delete(id);
      }
    }
    return entries;
  }

  /** The entries after the bound ones. */
  #deriveTail(
    build: StyleBuild,
    generationOf: (node: bigint) => bigint,
  ): readonly NativeStyleStateEvidence[] {
    const last = this.#focusOnly;
    this.#focusOnly = focusOnlyStates(build, this.#unbound, generationOf).map((state) =>
      this.#entry(state),
    );
    for (const { node } of last) {
      if (!build.bound.has(node) && !this.#unbound.has(node)) this.#styleByNode.delete(node);
    }
    for (const entry of this.#focusOnly) this.#styleByNode.set(entry.node, entry);
    return [...this.#unbound.values(), ...this.#focusOnly];
  }
}

/** What is kept of a build: its indexes belong to the lists they were built for. */
const pointedOf = ({ nodes, focused, hovered, active }: Pointed): Pointed => ({
  nodes,
  focused,
  hovered,
  active,
});
