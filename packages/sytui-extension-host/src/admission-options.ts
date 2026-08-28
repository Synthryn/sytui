import type {
  ComponentHostAdmission,
  ComponentHostAdmissionOptions,
  ComponentHostClock,
} from "./contracts.ts";
import { immutableRecord, MISSING_DATA_PROPERTY } from "./detached-record.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object | null = Object.getPrototypeOf;
const OBJECT_HAS_OWN = Object.hasOwn;
const REFLECT_OWN_KEYS = Reflect.ownKeys;
const REFLECT_APPLY = Reflect.apply;
const ARRAY_IS_ARRAY = Array.isArray;
const NUMBER_IS_FINITE = Number.isFinite;
const WEAK_MAP_CONSTRUCTOR = WeakMap;

const WEAK_MAP_GET = captureMethod<
  WeakMap<object, ComponentHostAdmissionOptions>,
  [object],
  ComponentHostAdmissionOptions | undefined
>(WeakMap.prototype, "get");
const WEAK_MAP_SET = captureMethod<
  WeakMap<object, ComponentHostAdmissionOptions>,
  [object, ComponentHostAdmissionOptions],
  WeakMap<object, ComponentHostAdmissionOptions>
>(WeakMap.prototype, "set");

const MAX_CLOCK_PROTOTYPE_DEPTH = 8;
const EMPTY_ADMISSION_OPTIONS = immutableRecord<ComponentHostAdmissionOptions>([]);
const ADMISSION_OPTIONS = new WEAK_MAP_CONSTRUCTOR<
  ComponentHostAdmission,
  ComponentHostAdmissionOptions
>();

/** Copy the host options once before admission consults any stateful input. */
export function snapshotAdmissionOptions(value: unknown): ComponentHostAdmissionOptions | null {
  try {
    if (!isRecord(value) || !hasOnlyKnownKeys(value)) return null;
    const hasNowEpochMs = REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [value, "nowEpochMs"]);
    const nowEpochMs = readDataProperty(value, "nowEpochMs");
    if (hasNowEpochMs && nowEpochMs === MISSING_DATA_PROPERTY) return null;
    const capturedNowEpochMs = hasNowEpochMs ? nowEpochMs : undefined;
    if (
      capturedNowEpochMs !== undefined &&
      (typeof capturedNowEpochMs !== "number" ||
        !REFLECT_APPLY(NUMBER_IS_FINITE, undefined, [capturedNowEpochMs]))
    ) {
      return null;
    }
    const hasClock = REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [value, "clock"]);
    const clockValue = readDataProperty(value, "clock");
    if (hasClock && clockValue === MISSING_DATA_PROPERTY) return null;
    const entries: Array<readonly [string, unknown]> = [];
    if (capturedNowEpochMs !== undefined) entries.push(["nowEpochMs", capturedNowEpochMs]);
    if (!hasClock || clockValue === undefined) {
      return immutableRecord<ComponentHostAdmissionOptions>(entries);
    }
    const clock = snapshotClock(clockValue);
    if (clock === null) return null;
    entries.push(["clock", clock]);
    return immutableRecord<ComponentHostAdmissionOptions>(entries);
  } catch {
    return null;
  }
}

/** Associate the immutable options snapshot with its immutable admission. */
export function rememberAdmissionOptions(
  admission: ComponentHostAdmission,
  options: ComponentHostAdmissionOptions,
): void {
  REFLECT_APPLY(WEAK_MAP_SET, ADMISSION_OPTIONS, [admission, options]);
}

/** Read the snapshot captured by admission instead of the caller's mutable object. */
export function admissionOptionsValue(
  admission: ComponentHostAdmission,
): ComponentHostAdmissionOptions {
  return REFLECT_APPLY(WEAK_MAP_GET, ADMISSION_OPTIONS, [admission]) ?? EMPTY_ADMISSION_OPTIONS;
}

function snapshotClock(value: unknown): ComponentHostClock | null {
  if (!isRecord(value)) return null;
  const method = findDataMethod(value, "now");
  if (method === null) return null;
  return immutableRecord<ComponentHostClock>([
    [
      "now",
      (): number => {
        const result: unknown = REFLECT_APPLY(method, value, []);
        return typeof result === "number" ? result : Number.NaN;
      },
    ],
  ]);
}

function findDataMethod(value: object, key: PropertyKey): ((this: object) => unknown) | null {
  let current: object | null = value;
  for (let depth = 0; current !== null && depth < MAX_CLOCK_PROTOTYPE_DEPTH; depth += 1) {
    const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(current, key);
    if (descriptor !== undefined) {
      if (
        !REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"]) ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined ||
        typeof descriptor.value !== "function"
      ) {
        return null;
      }
      return isClockMethod(descriptor.value) ? descriptor.value : null;
    }
    current = OBJECT_GET_PROTOTYPE_OF(current);
  }
  return null;
}

function hasOnlyKnownKeys(value: object): boolean {
  const keys = REFLECT_APPLY(REFLECT_OWN_KEYS, undefined, [value]);
  for (const key of keys) {
    if (key !== "nowEpochMs" && key !== "clock") return false;
  }
  return true;
}

function readDataProperty(value: object, key: PropertyKey): unknown {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
  if (
    descriptor === undefined ||
    !REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"]) ||
    descriptor.get !== undefined ||
    descriptor.set !== undefined
  ) {
    return MISSING_DATA_PROPERTY;
  }
  return descriptor.value;
}

function isRecord(value: unknown): value is object {
  return (
    typeof value === "object" &&
    value !== null &&
    !REFLECT_APPLY(ARRAY_IS_ARRAY, undefined, [value])
  );
}

function isClockMethod(value: unknown): value is (this: object) => unknown {
  return typeof value === "function";
}

type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

function captureMethod<Receiver, Arguments extends readonly unknown[], Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (
    descriptor === undefined ||
    !REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"])
  ) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate)) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}
