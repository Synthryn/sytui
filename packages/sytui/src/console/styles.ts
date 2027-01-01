import type { NativeSessionHandle } from "../host/index.ts";
import { idOf, type Instance, type Page } from "./elements-tree.ts";
import type { ComputedValue, ElementClass, ElementStyle } from "./schema.ts";
import { resolveStyles, type Outcome, type Resolved } from "./styles-cascade.ts";
import { classesOf } from "./styles-classes.ts";
import { ComputedReader, together } from "./styles-computed.ts";
import { parentOf, type ConditionFacts } from "./styles-conditions.ts";

const SIDES = ["top", "right", "bottom", "left"];

/**
 * Properties that are told as one when every part has the same value from the same class, with the
 * parts in the order of CSS.
 */
const TOGETHER: readonly (readonly [whole: string, parts: readonly string[]])[] = [
  ["margin", SIDES.map((side) => `margin-${side}`)],
  ["padding", SIDES.map((side) => `padding-${side}`)],
  ["inset", SIDES],
  ["border-width", SIDES.map((side) => `border-${side}-width`)],
  ["border-style", SIDES.map((side) => `border-${side}-style`)],
  ["border-color", SIDES.map((side) => `border-${side}-color`)],
  [
    "border-radius",
    ["top-left", "top-right", "bottom-right", "bottom-left"].map((at) => `border-${at}-radius`),
  ],
  ["gap", ["row-gap", "column-gap"]],
  ["overflow", ["overflow-x", "overflow-y"]],
];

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
  readonly #computed: ComputedReader;
  #facts: ConditionFacts | null = null;
  readonly #resolved = new Map<string, Outcome | null>();

  constructor(page: Page) {
    this.#page = page;
    this.#computed = new ComputedReader(page);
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

  /** What became of each class of an element; null when that cannot be told. */
  classes(instance: Instance): readonly ElementClass[] | null {
    const outcome = this.#outcome(instance);
    if (outcome === null) return null;
    const { clean } = this.#page;
    const found = classesOf(this.#page, this.#factsNow(), instance, outcome, (at) => this.of(at));
    return found.map(({ name, state, to, reason }) => ({
      name: clean(name),
      state,
      to: to === null ? null : clean(to),
      reason,
    }));
  }

  /** The same as an answer holds it; null when it cannot be told. */
  list(instance: Instance): readonly ElementStyle[] | null {
    const resolved = this.of(instance);
    if (resolved === null) return null;
    if (resolved.size === 0) return [];
    const left = new Map(resolved);
    const { clean } = this.#page;
    const used = this.#computed.of(instance, resolved.keys());
    const styles: ElementStyle[] = [];
    const add = (
      property: string,
      { value, from }: Resolved,
      computed: ComputedValue | null,
    ): void => {
      styles.push({
        property,
        value: clean(value),
        computed,
        from: from === null ? null : clean(from),
      });
    };
    for (const [whole, parts] of TOGETHER) {
      const all = parts.map((part) => left.get(part));
      const [first] = all;
      if (first === undefined) continue;
      if (!all.every((one) => one?.value === first.value && one.from === first.from)) continue;
      const computed = together(parts.map(used));
      if (computed === undefined) continue;
      add(whole, first, computed);
      for (const part of parts) left.delete(part);
    }
    for (const [property, value] of left) add(property, value, used(property));
    return styles.toSorted((a, b) => (a.property < b.property ? -1 : 1));
  }
}
