import type { ComponentExecutionGate, ComponentExecutionGateResult } from "./contracts.ts";
import { immutableRecord } from "./detached-record.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const REFLECT_APPLY = Reflect.apply;
const REFLECT_GET = Reflect.get;

type ComponentExecutionGateRun = (
  this: ComponentExecutionGate,
  limitMicros: number,
  operation: () => Promise<unknown>,
) => Promise<ComponentExecutionGateResult>;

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
