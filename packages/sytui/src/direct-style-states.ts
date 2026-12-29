import { predictedInitialFocus } from "./host/initial-focus.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeStyleStateEvidence,
  NativeTargetBinding,
} from "./host/index.ts";
import { cloneNativeSnapshot, sameNativeData } from "./host/native-input-publication-private.ts";
import type { DirectStyleEvidence, StyleEvidenceMap } from "./react/index.ts";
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

const parentMaps = new WeakMap<ParentEntries, ReadonlyMap<bigint, bigint | null>>();

/** The parent of every node, built once for each parent list; frames that keep the tree share it. */
function parentsOf(entries: ParentEntries): ReadonlyMap<bigint, bigint | null> {
  const known = parentMaps.get(entries);
  if (known !== undefined) return known;
  const parents = new Map(entries.map((entry) => [entry.childId, entry.parentId]));
  parentMaps.set(entries, parents);
  return parents;
}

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

/** What every node's style state reads besides the node's own binding and markers. */
interface StyleBuild {
  readonly nodes: DirectStyleNodes;
  readonly focused: string | null;
  readonly hovered: ReadonlySet<string>;
  readonly active: string | undefined;
  readonly flags: Map<string, AccessibilityState>;
  readonly bound: ReadonlySet<string>;
  /** Every live node has an entry. */
  readonly alive: ReadonlyMap<bigint, bigint | null>;
  /** Position of each bound native node in the binding list. */
  readonly index: ReadonlyMap<string, number>;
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
    flags: new Map(artifacts.accessibility.nodes.map((node) => [node.id, node.state])),
    bound: new Set(bindings.map((binding) => binding.nativeNode)),
    alive: parentsOf(artifacts.parents),
    index: new Map(bindings.map((binding, position) => [binding.nativeNode, position])),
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

/** Whether the tree, the bindings and what focus is predicted from are those of `previous`. */
function sameTree(previous: StyleInputs, next: StyleInputs): boolean {
  return (
    previous.bindings === next.bindings &&
    previous.focusOrder === next.focusOrder &&
    previous.focusScopes === next.focusScopes &&
    previous.parents === next.parents &&
    previous.defaultFocusTarget === next.defaultFocusTarget
  );
}

/** Whether no node gained or lost hover, focus or a press. */
function sameStates(before: DirectStyleNodes, after: DirectStyleNodes): boolean {
  return (
    before.focused === after.focused &&
    before.hovered === after.hovered &&
    before.active === after.active &&
    before.focusVisible === after.focusVisible &&
    sameNodes(before.focusWithin, after.focusWithin)
  );
}

type AccessibilityNodes = StyleInputs["accessibilityNodes"];

/**
 * Writes the flags that differ between two accessibility lists of the same nodes and adds those
 * nodes to `moved`; false when the lists do not name the same nodes in the same places.
 */
function moveFlags(
  flags: Map<string, AccessibilityState>,
  before: AccessibilityNodes,
  after: AccessibilityNodes,
  moved: Set<bigint>,
): boolean {
  if (before === after) return true;
  if (before.length !== after.length) return false;
  for (const [index, node] of after.entries()) {
    const held = before[index];
    if (held === node) continue;
    if (held?.id !== node.id) return false;
    flags.set(node.id, node.state);
    moved.add(BigInt(node.id));
  }
  return true;
}

/** Adds the members only one of the two collections has. */
function addMoved<T>(before: Iterable<T>, after: Iterable<T>, add: (member: T) => void): void {
  const left = new Set(before);
  const right = new Set(after);
  for (const member of left) if (!right.has(member)) add(member);
  for (const member of right) if (!left.has(member)) add(member);
}

/** `build` with hover, focus and press moved to `styleNodes`; adds the nodes they moved between. */
function moveStates(
  build: StyleBuild,
  artifacts: InputInteractionArtifactSnapshot,
  styleNodes: DirectStyleNodes,
  defaultFocusTarget: bigint | null,
  moved: Set<bigint>,
): StyleBuild {
  const nodes = withInitialFocus(styleNodes, artifacts, defaultFocusTarget);
  const next: StyleBuild = {
    ...build,
    nodes,
    focused: nodes.focused?.toString(10) ?? null,
    hovered: hoverChain(nodes.hovered, artifacts),
    active: nodes.active?.toString(10),
  };
  const before = build.nodes;
  for (const node of [before.focused, nodes.focused, before.active, nodes.active]) {
    if (node !== null && node !== undefined) moved.add(node);
  }
  addMoved(build.hovered, next.hovered, (id) => moved.add(BigInt(id)));
  addMoved(before.focusWithin ?? [], nodes.focusWithin ?? [], (node) => moved.add(node));
  return next;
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
  #bindingByNode = new Map<string, NativeTargetBinding>();
  #inputs: StyleInputs | null = null;
  #build: StyleBuild | null = null;
  #styles: readonly NativeStyleStateEvidence[] = [];
  #styleByNode = new Map<string, NativeStyleStateEvidence>();
  /** The entries after the bound ones that come from evidence, in the evidence map's order. */
  #unbound = new Map<string, NativeStyleStateEvidence>();
  /** The entries after those: nodes that own focus and nothing else. */
  #focusOnly: readonly NativeStyleStateEvidence[] = [];

  /** One binding per interaction target; a direct node's public and native ids coincide. */
  bindings(
    artifacts: InputInteractionArtifactSnapshot,
    generationOf: (node: bigint) => bigint,
  ): readonly NativeTargetBinding[] {
    if (this.#targets === artifacts.targets) return this.#bindings;
    const byNode = new Map<string, NativeTargetBinding>();
    const list = artifacts.targets.map((target) => {
      const node = target.nodeId.toString(10);
      const generation = generationOf(target.nodeId).toString(10);
      const known = this.#bindingByNode.get(node);
      const binding =
        known?.generation === generation
          ? known
          : cloneNativeSnapshot({ publicNode: node, nativeNode: node, generation });
      byNode.set(node, binding);
      return binding;
    });
    this.#bindings = cloneNativeSnapshot(list);
    this.#bindingByNode = byNode;
    this.#targets = artifacts.targets;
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
      sameTree(known, inputs) &&
      this.#move(known, inputs, artifacts, this.#replay(changes), generationOf)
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
    this.#build = build.index.size === bindings.length ? build : null;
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
   * Re-derives, on the last build, the entries of the nodes in `moved` (their evidence changed) and
   * of those whose flags, hover, focus or press differ between the two inputs, which share
   * one tree. False when a full rebuild is needed.
   */
  #move(
    known: StyleInputs,
    next: StyleInputs,
    artifacts: InputInteractionArtifactSnapshot,
    moved: Set<bigint>,
    generationOf: (node: bigint) => bigint,
  ): boolean {
    const build = this.#build;
    if (build === null) return false;
    if (!moveFlags(build.flags, known.accessibilityNodes, next.accessibilityNodes, moved)) {
      return false;
    }
    const current = sameStates(known.nodes, next.nodes)
      ? build
      : moveStates(build, artifacts, next.nodes, next.defaultFocusTarget, moved);
    this.#build = current;
    if (moved.size === 0) return true;
    return this.#patch(current, moved, next.bindings, next.evidence, generationOf);
  }

  /** Replaces the entries of the `moved` nodes, in the order a fresh build gives them. */
  #patch(
    build: StyleBuild,
    moved: ReadonlySet<bigint>,
    bindings: readonly NativeTargetBinding[],
    evidence: StyleEvidenceMap,
    generationOf: (node: bigint) => bigint,
  ): boolean {
    const bound = bindings.length;
    if (moved.size * 4 > bound) return false;
    const last = this.#styles;
    // Copied on the first replaced entry: a patch that replaces none keeps the session's array.
    let entries: NativeStyleStateEvidence[] | undefined;
    for (const node of moved) {
      const id = node.toString(10);
      const position = build.index.get(id);
      if (position !== undefined) {
        const binding = bindings[position];
        if (binding === undefined) continue;
        const entry = this.#entry(boundState(build, binding, evidence.get(node)));
        this.#styleByNode.set(id, entry);
        if (entry !== (entries ?? last)[position]) {
          (entries ??= last.slice(0, bound))[position] = entry;
        }
        continue;
      }
      const markered = evidence.get(node);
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
    for (const entry of this.#focusOnly) this.#styleByNode.delete(entry.node);
    this.#focusOnly = focusOnlyStates(build, this.#unbound, generationOf).map((state) =>
      this.#entry(state),
    );
    for (const entry of this.#focusOnly) this.#styleByNode.set(entry.node, entry);
    const tail = [...this.#unbound.values(), ...this.#focusOnly];
    // Entries are shared records, so a patch that changed none keeps the array the session has.
    if (
      entries !== undefined ||
      last.length !== bound + tail.length ||
      tail.some((entry, at) => entry !== last[bound + at])
    ) {
      this.#styles = cloneNativeSnapshot((entries ?? last.slice(0, bound)).concat(tail));
    }
    return true;
  }
}
