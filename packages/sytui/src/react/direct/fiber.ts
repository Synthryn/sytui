import { ReactHostError } from "../host-props.ts";
import type { DirectInstance } from "./contract.ts";
import { Load, type Arrival } from "./load.ts";

// React's work tags of an error boundary and of what has an instance.
const CLASS_COMPONENT = 1;
const HOST_ROOT = 3;
const HOST_COMPONENT = 5;
const HOST_TEXT = 6;
const SUSPENSE = 13;
/** React's flag of an update: of a `Suspense` too, that waits. */
const UPDATE = 4;
/** React's flag of a parent with children to take out. */
const CHILD_DELETION = 16;
/** React's flag of a boundary that took an error, and threw away what it had built. */
const DID_CAPTURE = 128;

/** What is read of React's record of one component or element, in the tree it builds. */
export interface Fiber {
  readonly tag: number;
  readonly type: unknown;
  readonly flags: number;
  /** The flags of everything inside, once React is through with it. */
  readonly subtreeFlags: number;
  /** The children of the last commit that are not in the tree being built. */
  readonly deletions: readonly Fiber[] | null;
  readonly index: number;
  readonly pendingProps: unknown;
  readonly stateNode: unknown;
  readonly memoizedState: unknown;
  readonly alternate: Fiber | null;
  readonly return: Fiber | null;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
}

export function isFiber(value: unknown): value is Fiber {
  return typeof value === "object" && value !== null && "tag" in value && "return" in value;
}

/** Whether a boundary shows its fallback, in place of content React threw away. */
export const hasThrownAway = ({ tag, flags, memoizedState }: Fiber): boolean =>
  (flags & DID_CAPTURE) !== 0 || (tag === SUSPENSE && memoizedState !== null);

/** Whether a finished part of the tree may have removals, or a boundary with its fallback. */
export const mayHaveTaken = ({ flags, subtreeFlags }: Fiber): boolean =>
  ((flags | subtreeFlags) & (CHILD_DELETION | DID_CAPTURE | UPDATE)) !== 0;

/**
 * A boundary class may say with this static method how many shares of the limits it keeps free, by
 * its props; any other keeps one. Its errors also say how much it holds.
 */
export interface KeepsRoom {
  sharesKept(props: unknown): number;
}

const keepsRoom = (type: unknown): type is KeepsRoom =>
  typeof type === "function" && typeof Reflect.get(type, "sharesKept") === "function";

function catches({ tag, type, flags, stateNode }: Fiber): boolean {
  return (
    tag === CLASS_COMPONENT &&
    (flags & DID_CAPTURE) === 0 &&
    (typeof Reflect.get(Object(type), "getDerivedStateFromError") === "function" ||
      typeof Reflect.get(Object(stateNode), "componentDidCatch") === "function")
  );
}

/**
 * The shares of the limits that the boundaries around `fiber` keep free, at most `most`: content
 * that fills its boundary leaves room for the fallback and for the rest of the app.
 */
export function sharesAround(fiber: Fiber, most: number): number {
  let count = 0;
  for (let at = fiber.return; at !== null && count < most; at = at.return)
    if (catches(at)) count += keepsRoom(at.type) ? at.type.sharesKept(at.pendingProps) : 1;
  return Math.min(count, most);
}

/** How far React is through the content of the nearest boundary: it builds siblings in order. */
export function partBuilt(fiber: Fiber): number {
  let part = 0;
  for (let at = fiber; at.return !== null && !catches(at); at = at.return) {
    let count = 0;
    for (let sibling = at.return.child; sibling !== null; sibling = sibling.sibling) count += 1;
    part = (at.index + part) / Math.max(count, 1);
  }
  return part;
}

/** Adds to `inside` what the nearest boundary holds so far, if it is one that asks for it. */
export function weighBoundary(fiber: Fiber, inside: Load): void {
  let at: Fiber | null = fiber;
  while (at !== null && !catches(at)) at = at.return;
  if (at !== null && keepsRoom(at.type)) weigh(at.child, "new", inside, inside);
}

/** Whether the element around `fiber` is mounted, so that `fiber` may go before another in it. */
export function arrivalOf(fiber: Fiber): Arrival {
  let at = fiber.return;
  while (at !== null && at.tag !== HOST_COMPONENT && at.tag !== HOST_ROOT) at = at.return;
  return at === null || at.alternate !== null ? "inserted" : "new";
}

/** Adds the elements of the tree being built, without those React threw away or takes out. */
export function weigh(first: Fiber | null, arrival: Arrival, mounted: Load, built: Load): void {
  for (let fiber = first; fiber !== null; fiber = fiber.sibling) {
    let inside = arrival;
    if (fiber.tag === HOST_COMPONENT || fiber.tag === HOST_TEXT) {
      // Its own element follows its children, so it can be missing still.
      const instance = fiber.stateNode as DirectInstance | null;
      if (instance?.emitted === true) {
        mounted.add(instance, "mounted");
        if (fiber.child === null) {
          // A text the element made itself has no fiber. Children that all go are in it still.
          weighInside(instance, mounted);
          takeOff(fiber.deletions, mounted);
        }
      } else if (instance !== null) built.add(instance, arrival);
      inside = fiber.alternate === null ? "new" : "inserted";
    }
    weigh(fiber.child, inside, mounted, built);
  }
}

/** Adds the mounted elements in `instance`. */
export function weighInside(instance: DirectInstance, mounted: Load): void {
  for (const child of instance.children) {
    if (child.emitted) mounted.add(child, "mounted");
    weighInside(child, mounted);
  }
}

/** Takes off what goes with this commit; what went with an earlier one counts nothing. */
function takeOff(deletions: readonly Fiber[] | null, mounted: Load): void {
  if (deletions === null) return;
  const gone = new Load();
  for (const fiber of deletions) weighMounted(fiber, gone);
  mounted.merge(gone, -1);
}

/** Adds the mounted elements of a fiber of the last commit. */
export function weighMounted(fiber: Fiber, mounted: Load): void {
  if (fiber.tag === HOST_COMPONENT || fiber.tag === HOST_TEXT) {
    const instance = fiber.stateNode as DirectInstance | null;
    // React clears the fibers of an earlier commit.
    if (instance === null) return;
    if (instance.emitted) mounted.add(instance, "mounted");
    if (fiber.child === null) weighInside(instance, mounted);
  }
  for (let child = fiber.child; child !== null; child = child.sibling) weighMounted(child, mounted);
}

export function isUnder(fiber: Fiber, above: Fiber): boolean {
  for (let at: Fiber | null = fiber; at !== null; at = at.return)
    if (at === above || at === above.alternate) return true;
  return false;
}

export function writtenIn(element: { readonly tag: string; readonly owner: string }): string {
  return `<${element.tag}>${element.owner === "" ? "" : ` (in ${element.owner})`}`;
}

export function tooDeep(
  element: { readonly tag: string; readonly owner: string },
  most: number,
): ReactHostError {
  return new ReactHostError(
    `element tree depth exceeds the limit of ${most} at ${writtenIn(element)}`,
    "nest fewer elements: flatten wrappers or bound the recursion",
  );
}
