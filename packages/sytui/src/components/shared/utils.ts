import { watchHandlerResult } from "../../runtime/handler-result.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefCallback,
  type RefObject,
} from "react";
import type { Key } from "react-stately";
import { cn } from "../../jsx/class-names.ts";
import { graphemeMetrics } from "../../controllers/index.ts";

type Handler = (...args: never[]) => unknown;

function isHandler(value: unknown): value is Handler {
  return typeof value === "function";
}

/** A mark that is set by a change and read-and-cleared by whoever acts on it. */
export function useDirtyFlag(): readonly [mark: () => void, take: () => boolean] {
  const flag = useRef(false);
  const mark = useCallback((): void => {
    flag.current = true;
  }, []);
  const take = useCallback((): boolean => {
    const was = flag.current;
    flag.current = false;
    return was;
  }, []);
  return [mark, take];
}

/** A callback with a stable identity that always runs the latest `callback`. */
export function useEvent<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result;
export function useEvent<Args extends unknown[], Result>(
  callback: ((...args: Args) => Result) | undefined,
): (...args: Args) => Result | undefined;
export function useEvent<Args extends unknown[], Result>(
  callback: ((...args: Args) => Result) | undefined,
): (...args: Args) => Result | undefined {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  });
  return useCallback((...args: Args) => latest.current?.(...args), []);
}

/** `value` as first seen under `key`: it keeps its identity until `key` changes. */
export function useStableBy<Value>(value: Value, key: unknown): Value {
  const [kept, setKept] = useState({ value, key });
  if (Object.is(kept.key, key)) return kept.value;
  setKept({ value, key });
  return value;
}

/** `value` keeping its identity while its JSON stays the same: an options literal written inline. */
export function useContentStable<Value>(value: Value): Value {
  return useStableBy(value, JSON.stringify(value));
}

export function chain<Args extends unknown[]>(
  ...callbacks: readonly (((...args: Args) => unknown) | undefined)[]
): (...args: Args) => void {
  return (...args) => {
    for (const callback of callbacks) watchHandlerResult(callback?.(...args));
  };
}

function setRef<Value>(ref: Ref<Value> | undefined, value: Value | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref !== undefined && ref !== null) ref.current = value;
}

export function mergeRefs<Value>(
  ...refs: readonly (Ref<Value> | undefined)[]
): RefCallback<Value> | undefined {
  const present = refs.filter((ref) => ref !== undefined && ref !== null);
  if (present.length === 0) return undefined;
  const [only] = present;
  if (present.length === 1 && typeof only === "function") return only;
  return (value) => {
    for (const ref of present) setRef(ref, value);
  };
}

/** `mergeRefs` as a hook, so render code only hands refs to a hook. */
export function useMergedRefs<Value>(
  first: Ref<Value> | undefined,
  second: Ref<Value> | undefined,
): RefCallback<Value> | undefined {
  return useMemo(() => mergeRefs(first, second), [first, second]);
}

/** A hook so the ref can sit in a props object without render-purity lint reading `current`. */
export function useHandleRef(): RefObject<DirectHandle | null> {
  return useRef<DirectHandle | null>(null);
}

/** The mounted handles by key, and one callback ref per key that keeps the map current. */
export function useKeyedHandles() {
  const [keyed] = useState(() => {
    const handles = new Map<Key, DirectHandle>();
    const callbacks = new Map<Key, Ref<DirectHandle>>();
    const refOf = (key: Key): Ref<DirectHandle> => {
      const known = callbacks.get(key);
      if (known !== undefined) return known;
      const callback = (handle: DirectHandle | null): void => {
        if (handle === null) {
          handles.delete(key);
          callbacks.delete(key);
        } else {
          handles.set(key, handle);
        }
      };
      callbacks.set(key, callback);
      return callback;
    };
    return { handles, refOf };
  });
  return keyed;
}

/** `useMergedRefs` with the `ref` prop, which render code must not read as `props.ref`. */
export function useMergedRefProp<Value>(
  first: Ref<Value> | undefined,
  props: { ref?: Ref<Value> | undefined },
): RefCallback<Value> | undefined {
  const { ref } = props;
  return useMergedRefs(first, ref);
}

/** `{ ref }` to spread: a literal `ref:` key holding a prop reads as a render-time ref access. */
export function useRefProp<Value>(props: { ref?: Ref<Value> | undefined }): {
  ref: Ref<Value> | undefined;
} {
  const { ref } = props;
  return { ref };
}

/**
 * Merges two prop bags, `b` over `a`: handlers chain (`a` first), `className` lists join with the later one winning,
 * `style` objects merge, and for every other key `b` wins when it is defined.
 */
export function mergeProps<A extends object, B extends object>(a: A, b: B): A & B {
  const merged: Record<string, unknown> = Object.fromEntries(Object.entries(a));
  for (const key of Object.keys(b)) {
    const left = merged[key];
    const right: unknown = Reflect.get(b, key);
    if (isHandler(left) && isHandler(right) && /^on[A-Z]/u.test(key)) {
      merged[key] = chain<never[]>(left, right);
    } else if (key === "className" && typeof left === "string" && typeof right === "string") {
      merged[key] = cn(left, right);
    } else if (
      key === "style" &&
      typeof left === "object" &&
      left !== null &&
      typeof right === "object" &&
      right !== null
    ) {
      merged[key] = { ...left, ...right };
    } else if (right !== undefined) {
      merged[key] = right;
    }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the merge keeps every key of both bags; the generic intersection cannot be proven
  return merged as A & B;
}

/** The terminal cells `value` takes on one line. */
export function textWidth(value: string): number {
  return graphemeMetrics(value).widths.reduce((sum, width) => sum + width, 0);
}
