/** One component's work in the last commit: how often it rendered and its own time, children excluded. */
export interface ComponentTiming {
  readonly name: string;
  readonly renders: number;
  readonly selfMs: number;
}

interface Fiber {
  readonly tag: number;
  readonly type: unknown;
  readonly flags: number;
  readonly actualDuration?: number;
  readonly alternate: Fiber | null;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
}

// React's work tags that run user render code (FunctionComponent, ClassComponent, ForwardRef,
// MemoComponent, SimpleMemoComponent) and the flag it sets on a fiber that rendered.
const COMPONENT_TAGS: ReadonlySet<number> = new Set([0, 1, 11, 14, 15]);
const PERFORMED_WORK = 1;

function isFiber(value: unknown): value is Fiber {
  return typeof value === "object" && value !== null && "tag" in value && "child" in value;
}

function nameOf(type: unknown): string {
  if (typeof type !== "function" && (typeof type !== "object" || type === null)) return "Anonymous";
  const named = type as { displayName?: unknown; name?: unknown; render?: unknown; type?: unknown };
  if (typeof named.displayName === "string") return named.displayName;
  if (typeof named.name === "string" && named.name !== "") return named.name;
  const inner = named.render ?? named.type;
  return typeof inner === "function" && inner.name !== "" ? inner.name : "Anonymous";
}

interface OpaqueRoot {
  readonly current: unknown;
}

const laneOf = (root: object, name: string): number => {
  const lanes: unknown = Reflect.get(root, name);
  return typeof lanes === "number" ? lanes : 0;
};

/**
 * The lanes React has still to render in a root, a bit for each kind of update; 0 when it is done.
 * Work that is suspended counts once what it waits for came.
 */
function pendingWork(root: object): number {
  const suspended = laneOf(root, "suspendedLanes") & ~laneOf(root, "pingedLanes");
  return laneOf(root, "pendingLanes") & ~suspended;
}

/**
 * Walks the committed fiber tree for components that rendered in the last commit. Durations
 * exist only under a React `Profiler` in a development or profiling React build; elsewhere
 * `selfMs` is 0. Subtrees React reused untouched (`child` shared with the alternate) are
 * skipped, which also keeps their stale durations out.
 */
function collectComponentTimings(rootFiber: unknown): readonly ComponentTiming[] {
  if (!isFiber(rootFiber)) return [];
  const byName = new Map<string, { renders: number; selfMs: number }>();
  const visit = (first: Fiber | null): void => {
    for (let fiber = first; fiber !== null; fiber = fiber.sibling) {
      const fresh = fiber.alternate === null || fiber.child !== fiber.alternate.child;
      if (COMPONENT_TAGS.has(fiber.tag) && (fiber.flags & PERFORMED_WORK) !== 0) {
        let self = fiber.actualDuration ?? 0;
        if (fresh) {
          for (let child = fiber.child; child !== null; child = child.sibling) {
            self -= child.actualDuration ?? 0;
          }
        }
        const name = nameOf(fiber.type);
        const entry = byName.get(name) ?? { renders: 0, selfMs: 0 };
        entry.renders += 1;
        entry.selfMs += Math.max(0, self);
        byName.set(name, entry);
      }
      if (fresh) visit(fiber.child);
    }
  };
  visit(rootFiber);
  return [...byName].map(([name, entry]) => ({ name, ...entry }));
}

/** What a profiler reads of a React root, worked out when it asks. */
export const rootReads = (
  root: OpaqueRoot,
): {
  readonly renderTimings: () => readonly ComponentTiming[];
  readonly pendingWork: () => number;
} => ({
  renderTimings: () => collectComponentTimings(root.current),
  pendingWork: () => pendingWork(root),
});
