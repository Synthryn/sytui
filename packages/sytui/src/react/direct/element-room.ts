import { MAX_DEPTH, ReactHostError } from "../host-props.ts";
import type { DirectInstance } from "./contract.ts";
import { ElementLimitError, excess, Load, type Arrival } from "./load.ts";

/** The error boundaries around one element that each keep a share of the limits free. */
const MAX_BOUNDARIES = 4;

// React's work tags of an error boundary and of what has an instance, and the flag of a boundary
// that draws its fallback.
const CLASS_COMPONENT = 1;
const HOST_ROOT = 3;
const HOST_COMPONENT = 5;
const HOST_TEXT = 6;
const DID_CAPTURE = 128;

interface Fiber {
  readonly tag: number;
  readonly type: unknown;
  readonly flags: number;
  readonly index: number;
  readonly stateNode: unknown;
  readonly alternate: Fiber | null;
  readonly return: Fiber | null;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
}

function isFiber(value: unknown): value is Fiber {
  return typeof value === "object" && value !== null && "tag" in value && "return" in value;
}

export function writtenIn(element: { readonly tag: string; readonly owner: string }): string {
  return `<${element.tag}>${element.owner === "" ? "" : ` (in ${element.owner})`}`;
}

export function tooDeep(element: { readonly tag: string; readonly owner: string }): ReactHostError {
  return new ReactHostError(
    `element tree depth exceeds the limit of ${MAX_DEPTH} at ${writtenIn(element)}`,
    "nest fewer elements: flatten wrappers or bound the recursion",
  );
}

function catches({ tag, type, flags, stateNode }: Fiber): boolean {
  return (
    tag === CLASS_COMPONENT &&
    (flags & DID_CAPTURE) === 0 &&
    (typeof Reflect.get(Object(type), "getDerivedStateFromError") === "function" ||
      typeof Reflect.get(Object(stateNode), "componentDidCatch") === "function")
  );
}

/**
 * Each boundary lowers the limits for what is inside it, so that content that fills its boundary
 * leaves room for the fallback and for the rest of the app.
 */
function boundariesAround(fiber: Fiber): number {
  let count = 0;
  for (let at = fiber.return; at !== null && count < MAX_BOUNDARIES; at = at.return)
    if (catches(at)) count += 1;
  return count;
}

/** How far React is through the content of the nearest boundary: it builds siblings in order. */
function partBuilt(fiber: Fiber): number {
  let part = 0;
  for (let at = fiber; at.return !== null && !catches(at); at = at.return) {
    let count = 0;
    for (let sibling = at.return.child; sibling !== null; sibling = sibling.sibling) count += 1;
    part = (at.index + part) / Math.max(count, 1);
  }
  return part;
}

/** Whether the element around `fiber` is mounted, so that `fiber` may go before another in it. */
function arrivalOf(fiber: Fiber): Arrival {
  let at = fiber.return;
  while (at !== null && at.tag !== HOST_COMPONENT && at.tag !== HOST_ROOT) at = at.return;
  return at === null || at.alternate !== null ? "inserted" : "new";
}

/** Adds the elements of the tree being built, without those React threw away or takes out. */
function weigh(first: Fiber | null, arrival: Arrival, mounted: Load, built: Load): void {
  for (let fiber = first; fiber !== null; fiber = fiber.sibling) {
    let inside = arrival;
    if (fiber.tag === HOST_COMPONENT || fiber.tag === HOST_TEXT) {
      // Its own element follows its children, so it can be missing still.
      const instance = fiber.stateNode as DirectInstance | null;
      if (instance?.emitted === true) mounted.add(instance, "mounted");
      else if (instance !== null) built.add(instance, arrival);
      inside = fiber.alternate === null ? "new" : "inserted";
    }
    weigh(fiber.child, inside, mounted, built);
  }
}

/**
 * Refuses what passes a limit while React still builds it: after the commit no boundary inside a
 * new subtree can take the error. React does not tell what it builds and throws away, nor what the
 * commit will remove, so the sum is an upper bound; only where that passes a limit is the tree
 * itself added up, and the sum goes on from there.
 */
export class ElementRoom {
  readonly #mounted: Load;
  #built = new Load();

  constructor(mounted: Load) {
    this.#mounted = mounted;
  }

  /** React starts a render from the root: what an earlier one built is mounted or gone. */
  start(): void {
    this.#built = new Load();
  }

  add(instance: DirectInstance, source: unknown): void {
    const mounted = this.#mounted;
    const arrival = isFiber(source) ? arrivalOf(source) : "inserted";
    this.#built.add(instance, arrival);
    if (excess(mounted, this.#built, MAX_BOUNDARIES) === null || !isFiber(source)) return;
    const boundaries = boundariesAround(source);
    if (excess(mounted, this.#built, boundaries) === null) return;
    let top = source;
    while (top.return !== null) top = top.return;
    const kept = new Load();
    const built = new Load();
    weigh(top.child, "inserted", kept, built);
    built.add(instance, arrival);
    // The root has no fiber of its own in the tree.
    built.elements += kept.elements + 1 - mounted.elements;
    built.text += kept.text - mounted.text;
    built.context += kept.context - mounted.context;
    this.#built = built;
    const limit = excess(mounted, built, boundaries);
    if (limit !== null) throw new ElementLimitError(limit, partBuilt(source));
  }
}
