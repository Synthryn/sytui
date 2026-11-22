import { predictedInitialFocus } from "./host/initial-focus.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeStyleStateEvidence,
  NativeTargetBinding,
} from "./host/index.ts";
import { cloneNativeSnapshot, sameNativeData } from "./host/native-input-publication-private.ts";
import type { DirectStyleEvidence } from "./react/index.ts";
import type { DirectStyleNodes } from "./direct-events.ts";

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
  const parents = new Map(artifacts.parents.map((entry) => [entry.childId, entry.parentId]));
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
    ...(evidence.checked === undefined ? {} : { checked: evidence.checked }),
    ...(evidence.expanded === undefined ? {} : { expanded: evidence.expanded }),
    ...(evidence.disabled === true ? { disabled: true } : {}),
    ...(evidence.container === null ? {} : { container: evidence.container }),
  };
}

/**
 * Class-variant evidence for direct nodes: the Rust style runtime resolves `focus:`, `hover:`,
 * `active:`, `selected:`, `disabled:`, `aria-*:`, `data-*:`, `group-*:`, `peer-*:` and `@container`
 * conditions from it. Only set states are sent; a node with attributes or markers but no
 * interaction target still gets its entry.
 */
/** `aria-checked`/`aria-expanded` of "true" also drive the `checked`/`expanded` states. */
function ariaTrue(evidence: DirectStyleEvidence | undefined, key: string): boolean {
  return evidence?.aria.some((entry) => entry.key === key && entry.value === "true") === true;
}

/** The hit node and its ancestors: like CSS `:hover`, every element under the pointer is hovered. */
function hoverChain(
  hit: bigint | null,
  artifacts: InputInteractionArtifactSnapshot,
): ReadonlySet<string> {
  const parents = new Map(artifacts.parents.map((entry) => [entry.childId, entry.parentId]));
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
  readonly flags: ReadonlyMap<string, AccessibilityState>;
  readonly bound: ReadonlySet<string>;
  readonly alive: ReadonlySet<bigint>;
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
    alive: new Set(artifacts.parents.map((parent) => parent.childId)),
    index: new Map(bindings.map((binding, position) => [binding.nativeNode, position])),
  };
}

/** The style state of one bound node. */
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
 * The states of live nodes that carry evidence or focus ownership but no binding: the frame being
 * committed may predate nodes they name.
 */
function unboundStates(
  build: StyleBuild,
  evidence: ReadonlyMap<bigint, DirectStyleEvidence>,
  generationOf: (node: bigint) => bigint,
): NativeStyleStateEvidence[] {
  const { nodes, bound, alive } = build;
  const states: NativeStyleStateEvidence[] = [];
  for (const [node, markered] of evidence) {
    const id = node.toString(10);
    if (!bound.has(id) && alive.has(node)) {
      states.push({
        node: id,
        generation: generationOf(node).toString(10),
        focusWithin: nodes.focusWithin?.includes(node) ?? false,
        ...markers(markered),
      });
    }
  }
  const present = new Set(states.map((entry) => entry.node));
  for (const node of nodes.focusWithin ?? []) {
    const id = node.toString(10);
    if (!bound.has(id) && !present.has(id) && alive.has(node)) {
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
  readonly evidence: ReadonlyMap<bigint, DirectStyleEvidence>;
  readonly nodes: DirectStyleNodes;
}

/** Whether every input but the evidence is the one the states were built from. */
function sameStyleSources(previous: StyleInputs, next: StyleInputs): boolean {
  const { nodes: before } = previous;
  const { nodes: after } = next;
  return (
    previous.bindings === next.bindings &&
    previous.accessibilityNodes === next.accessibilityNodes &&
    previous.focusOrder === next.focusOrder &&
    previous.focusScopes === next.focusScopes &&
    previous.parents === next.parents &&
    previous.defaultFocusTarget === next.defaultFocusTarget &&
    before.focused === after.focused &&
    before.hovered === after.hovered &&
    before.active === after.active &&
    before.focusVisible === after.focusVisible &&
    sameNodes(before.focusWithin, after.focusWithin)
  );
}

/** The nodes whose evidence record is not the one the states were built from. */
function changedEvidence(
  previous: ReadonlyMap<bigint, DirectStyleEvidence>,
  next: ReadonlyMap<bigint, DirectStyleEvidence>,
): bigint[] {
  const changed: bigint[] = [];
  for (const [node, value] of next) if (previous.get(node) !== value) changed.push(node);
  for (const node of previous.keys()) if (!next.has(node)) changed.push(node);
  return changed;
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
  /** The nodes of the entries after the bound ones. */
  #unboundIds: readonly string[] = [];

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
    evidence: ReadonlyMap<bigint, DirectStyleEvidence>,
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
    const known = this.#inputs;
    if (known !== null && sameStyleSources(known, inputs)) {
      const changed = changedEvidence(known.evidence, evidence);
      if (changed.length === 0) return this.#styles;
      if (this.#patch(changed, bindings, evidence, generationOf)) {
        // The root mutates its evidence map in place, so keep a copy to notice later changes.
        this.#inputs = { ...inputs, evidence: new Map(evidence) };
        return this.#styles;
      }
    }
    this.#rebuild(bindings, artifacts, nodes, evidence, generationOf, defaultFocusTarget);
    // The root mutates its evidence map in place, so keep a copy to notice later changes.
    this.#inputs = { ...inputs, evidence: new Map(evidence) };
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
    evidence: ReadonlyMap<bigint, DirectStyleEvidence>,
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
    const tail = unboundStates(build, evidence, generationOf).map(keep);
    this.#styles = cloneNativeSnapshot([...head, ...tail]);
    this.#styleByNode = byNode;
    this.#unboundIds = tail.map((entry) => entry.node);
    // A binding list that names a node twice has no single position to patch.
    this.#build = build.index.size === bindings.length ? build : null;
  }

  /**
   * Re-derives only the entries of `changed` nodes (and the unbound ones, which are few) when the
   * rest of the inputs are those of the last build; false when a full rebuild is needed.
   */
  #patch(
    changed: readonly bigint[],
    bindings: readonly NativeTargetBinding[],
    evidence: ReadonlyMap<bigint, DirectStyleEvidence>,
    generationOf: (node: bigint) => bigint,
  ): boolean {
    const build = this.#build;
    const bound = bindings.length;
    if (build === null || changed.length * 4 > bound) return false;
    const entries = this.#styles.slice(0, bound);
    for (const node of changed) {
      const id = node.toString(10);
      const position = build.index.get(id);
      const binding = position === undefined ? undefined : bindings[position];
      if (position === undefined || binding === undefined) continue;
      const entry = this.#entry(boundState(build, binding, evidence.get(node)));
      this.#styleByNode.set(id, entry);
      entries[position] = entry;
    }
    const tail = unboundStates(build, evidence, generationOf).map((state) => this.#entry(state));
    for (const id of this.#unboundIds) this.#styleByNode.delete(id);
    for (const entry of tail) this.#styleByNode.set(entry.node, entry);
    this.#unboundIds = tail.map((entry) => entry.node);
    this.#styles = cloneNativeSnapshot([...entries, ...tail]);
    return true;
  }
}
