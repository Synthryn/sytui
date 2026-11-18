import { useCallback, useLayoutEffect, useRef, useState, type Ref, type RefCallback } from "react";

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

/** Runs every defined function with the same arguments, in order. */
export function chain<Args extends unknown[]>(
  ...callbacks: readonly (((...args: Args) => unknown) | undefined)[]
): (...args: Args) => void {
  return (...args) => {
    for (const callback of callbacks) callback?.(...args);
  };
}

function setRef<Value>(ref: Ref<Value> | undefined, value: Value | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref !== undefined && ref !== null) ref.current = value;
}

/** One ref callback that fills every given ref. */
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

/**
 * Merges two prop bags, `b` over `a`: handlers chain (`a` first), `className` concatenates,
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
      merged[key] = `${left} ${right}`;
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
