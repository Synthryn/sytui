import type { NativeSessionHandle } from "../host/index.ts";
import { idOf, type Instance, type Page } from "./elements-tree.ts";
import { resolveStyles, type Outcome, type Resolved } from "./styles-cascade.ts";
import { parentOf, type ConditionFacts } from "./styles-conditions.ts";

/** The element and everything around it, from `node` up. */
function chainOf(page: Page, node: bigint | null | undefined): ReadonlySet<Instance> {
  const chain = new Set<Instance>();
  let at: Instance | null =
    node === null || node === undefined ? null : (page.view.direct.elementOf(node) ?? null);
  for (; at !== null; at = parentOf(at)) chain.add(at);
  return chain;
}

function paintsCells(session: NativeSessionHandle | null): boolean | null {
  const painted = session?.terminalObservation?.()?.paintedBackend ?? null;
  return painted === null ? null : painted === "cell";
}

function factsOf(page: Page): ConditionFacts {
  const { view, commit } = page;
  const { direct } = view;
  const { hovered, active, focused, focusVisible } = direct.styleNodes();
  const focus = focused ?? (page.focused === null ? null : BigInt(page.focused));
  return {
    columns: commit.columns,
    environment: page.environment,
    grid: paintsCells(view.session()),
    pixelLayout: view.pixelLayout,
    hovered: chainOf(page, hovered),
    active: chainOf(page, active),
    focused: focus === null ? null : (direct.elementOf(focus) ?? null),
    focusVisible: focusVisible === true,
    focusWithin: chainOf(page, focus),
    bound: new Set(view.artifacts()?.targets.map(({ nodeId }) => nodeId.toString(10))),
    evidence: direct.styleEvidence(),
  };
}

/** The styles of the elements of one page, each worked out once. */
export class PageStyles {
  readonly #page: Page;
  #facts: ConditionFacts | null = null;
  readonly #resolved = new Map<string, Outcome | null>();

  constructor(page: Page) {
    this.#page = page;
  }

  /** What the classes and the `style` of an element set; null when that cannot be told. */
  of(instance: Instance): ReadonlyMap<string, Resolved> | null {
    return this.#outcome(instance)?.values ?? null;
  }

  #outcome(instance: Instance): Outcome | null {
    const id = idOf(instance);
    let resolved = this.#resolved.get(id);
    if (resolved === undefined) {
      resolved = resolveStyles(this.#page, this.#factsNow(), instance);
      this.#resolved.set(id, resolved);
    }
    return resolved;
  }

  #factsNow(): ConditionFacts {
    this.#facts ??= factsOf(this.#page);
    return this.#facts;
  }
}
