import type { ComponentExecutionGate, ComponentExecutionGateResult } from "./contracts.ts";
import { immutableRecord } from "./detached-record.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const REFLECT_APPLY = Reflect.apply;
const REFLECT_GET = Reflect.get;
const SET_TIMEOUT = setTimeout;
const CLEAR_TIMEOUT = clearTimeout;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

type ComponentExecutionGateRun = (
  this: ComponentExecutionGate,
  limitMicros: number,
  operation: () => Promise<unknown>,
) => Promise<ComponentExecutionGateResult>;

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
        if (!Number.isSafeInteger(limitMicros) || limitMicros <= 0) {
          return { kind: "deadline" };
        }
        const timeoutMs = Math.min(MAX_TIMER_DELAY_MS, Math.ceil(limitMicros / 1_000));
        let timer: ReturnType<typeof setTimeout> | null = null;
        const completed = Promise.resolve()
          .then(operation)
          .then((value) => ({ kind: "completed" as const, value }));
        void completed.catch(() => undefined);
        const deadline = new Promise<ComponentExecutionGateResult>((resolve) => {
          timer = SET_TIMEOUT(() => resolve({ kind: "deadline" }), timeoutMs);
        });
        try {
          return await Promise.race([completed, deadline]);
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
