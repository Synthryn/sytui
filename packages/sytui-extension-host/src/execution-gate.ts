import type { ComponentExecutionGate, ComponentExecutionGateResult } from "./contracts.ts";
import { immutableRecord } from "./detached-record.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const REFLECT_APPLY = Reflect.apply;
const REFLECT_GET = Reflect.get;
const PROMISE_CONSTRUCTOR = Promise;
const PROMISE_RESOLVE = captureMethod<PromiseResolve>(
  PROMISE_CONSTRUCTOR,
  "resolve",
  isPromiseResolve,
);
const PROMISE_RACE = captureMethod<PromiseRace>(PROMISE_CONSTRUCTOR, "race", isPromiseRace);
const PROMISE_THEN = captureMethod<PromiseThen>(
  PROMISE_CONSTRUCTOR.prototype,
  "then",
  isPromiseThen,
);
const PROMISE_SPECIES = Symbol.species;
const SAFE_PROMISE_CONSTRUCTOR = createSafePromiseConstructor();
const NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const MATH_MIN = Math.min;
const MATH_CEIL = Math.ceil;
const SET_TIMEOUT = setTimeout;
const CLEAR_TIMEOUT = clearTimeout;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

type ComponentExecutionGateRun = (
  this: ComponentExecutionGate,
  limitMicros: number,
  operation: () => Promise<unknown>,
) => Promise<ComponentExecutionGateResult>;

type PromiseResolve = <Value>(this: typeof Promise, value: Value) => Promise<Awaited<Value>>;

type PromiseRace = <Value>(
  this: typeof Promise,
  values: Iterable<Value | PromiseLike<Value>>,
) => Promise<Awaited<Value>>;

type PromiseThen = <Value, Fulfilled, Rejected = never>(
  this: Promise<Value>,
  onFulfilled: ((value: Value) => Fulfilled | PromiseLike<Fulfilled>) | null | undefined,
  onRejected: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null | undefined,
) => Promise<Awaited<Fulfilled> | Awaited<Rejected>>;

function resolvePromise<Value>(value: Value): Promise<Awaited<Value>> {
  return REFLECT_APPLY(PROMISE_RESOLVE, SAFE_PROMISE_CONSTRUCTOR, [value]);
}

function thenPromise<Value, Fulfilled, Rejected = never>(
  promise: Promise<Value>,
  onFulfilled: (value: Value) => Fulfilled | PromiseLike<Fulfilled>,
  onRejected?: (reason: unknown) => Rejected | PromiseLike<Rejected>,
): Promise<Awaited<Fulfilled> | Awaited<Rejected>> {
  return REFLECT_APPLY(PROMISE_THEN, promise, [onFulfilled, onRejected]);
}

function racePromises<Value>(
  values: Iterable<Value | PromiseLike<Value>>,
): Promise<Awaited<Value>> {
  return REFLECT_APPLY(PROMISE_RACE, SAFE_PROMISE_CONSTRUCTOR, [values]);
}

function createSafePromiseConstructor(): typeof Promise {
  class SafePromise<Value> extends Promise<Value> {}
  void OBJECT_DEFINE_PROPERTY(SafePromise, "resolve", {
    configurable: false,
    enumerable: false,
    value: PROMISE_RESOLVE,
    writable: false,
  });
  void OBJECT_DEFINE_PROPERTY(SafePromise, PROMISE_SPECIES, {
    configurable: false,
    enumerable: false,
    value: SafePromise,
    writable: false,
  });
  void OBJECT_DEFINE_PROPERTY(SafePromise.prototype, "then", {
    configurable: false,
    enumerable: false,
    value: PROMISE_THEN,
    writable: false,
  });
  return SafePromise;
}

function captureMethod<Method>(
  target: object,
  key: PropertyKey,
  guard: (value: unknown) => value is Method,
): Method {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(target, key);
  const candidate: unknown = descriptor?.value;
  if (descriptor === undefined || !OBJECT_HAS_OWN(descriptor, "value") || !guard(candidate)) {
    throw new TypeError("required execution gate intrinsic is unavailable");
  }
  return candidate;
}

function isPromiseResolve(value: unknown): value is PromiseResolve {
  return typeof value === "function";
}

function isPromiseRace(value: unknown): value is PromiseRace {
  return typeof value === "function";
}

function isPromiseThen(value: unknown): value is PromiseThen {
  return typeof value === "function";
}

/**
 * Create the default wall-clock gate for process-backed runner operations.
 * A deadline result does not cancel the operation; the supervisor performs
 * the required runner disposal before exposing the failure.
 */
export function createComponentExecutionGate(): ComponentExecutionGate {
  return immutableRecord<ComponentExecutionGate>([
    [
      "run",
      async (
        limitMicros: number,
        operation: () => Promise<unknown>,
      ): Promise<ComponentExecutionGateResult> => {
        if (!NUMBER_IS_SAFE_INTEGER(limitMicros) || limitMicros <= 0) {
          return { kind: "deadline" };
        }
        const timeoutMs = MATH_MIN(MAX_TIMER_DELAY_MS, MATH_CEIL(limitMicros / 1_000));
        let timer: ReturnType<typeof setTimeout> | null = null;
        const operationResult = thenPromise(resolvePromise(undefined), operation);
        const completed = thenPromise(operationResult, (value) => ({
          kind: "completed" as const,
          value,
        }));
        void thenPromise(
          completed,
          (value) => value,
          () => ({ kind: "completed" as const, value: undefined }),
        );
        const deadline = new SAFE_PROMISE_CONSTRUCTOR<ComponentExecutionGateResult>((resolve) => {
          timer = SET_TIMEOUT(() => resolve({ kind: "deadline" }), timeoutMs);
        });
        try {
          return await racePromises([completed, deadline]);
        } finally {
          if (timer !== null) CLEAR_TIMEOUT(timer);
        }
      },
    ],
  ]);
}

/** Capture an own gate operation before caller-owned hooks can be substituted. */
export function captureExecutionGate(value: unknown): ComponentExecutionGate | null {
  if (!isObjectLike(value)) return null;
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, "run");
  } catch {
    return null;
  }
  if (
    descriptor === undefined ||
    !REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"]) ||
    descriptor.get !== undefined ||
    descriptor.set !== undefined ||
    !isComponentExecutionGateRun(descriptor.value)
  ) {
    return null;
  }
  const run = descriptor.value;
  return immutableRecord<ComponentExecutionGate>([
    [
      "run",
      async (
        limitMicros: number,
        operation: () => Promise<unknown>,
      ): Promise<ComponentExecutionGateResult> => {
        const result: unknown = await REFLECT_APPLY(run, value, [limitMicros, operation]);
        if (!isComponentExecutionGateResult(result)) {
          throw new TypeError("the execution gate returned an invalid result");
        }
        return result;
      },
    ],
  ]);
}

function isComponentExecutionGateRun(value: unknown): value is ComponentExecutionGateRun {
  return typeof value === "function";
}

function isComponentExecutionGateResult(value: unknown): value is ComponentExecutionGateResult {
  if (value === null || typeof value !== "object") return false;
  const kind: unknown = REFLECT_GET(value, "kind");
  return kind === "completed" || kind === "deadline";
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}
