import {
  MAX_MOTION_DELAY_MS,
  MAX_MOTION_DURATION_MS,
  MAX_MOTION_REPEAT,
  type MotionCompilation,
} from "../core/motion-authoring.ts";
import {
  validatePropertyValue,
  type NativeMotionIntent,
  type SliceHandle,
  type SlicePropertyValue,
} from "../jsx/index.ts";

import { isNativeUint8Array } from "../runtime/native-safe.ts";

const MAX_U64 = (1n << 64n) - 1n;
const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;
const MAX_MOTION_STEPS = 4_096;
const clone = structuredClone;
const freeze = Object.freeze;
const Uint8ArrayConstructor = Uint8Array;

/** Detach and deeply validate reconciler-owned motion work. */
export function snapshotNativeMotionIntents(value: unknown): readonly NativeMotionIntent[] {
  assertPlainSnapshotGraph(value, new WeakSet(), new WeakSet());
  let snapshot: unknown;
  try {
    snapshot = clone(value);
  } catch (cause: unknown) {
    throw invalidMotionIntent("collection cannot be cloned", cause);
  }
  assertNativeMotionIntentCollection(snapshot);
  return freezeMotionSnapshot(snapshot, new WeakSet());
}

function assertNativeMotionIntentCollection(
  value: unknown,
): asserts value is readonly NativeMotionIntent[] {
  const intents = arrayValue(value, "collection");
  for (const intent of intents) assertNativeMotionIntent(intent);
}

function assertNativeMotionIntent(value: unknown): void {
  const intent = recordValue(value, "intent");
  stringValue(intent.identity, "identity");
  assertSliceHandle(intent.handle);
  if (intent.kind === "cancel") return;
  if (intent.kind !== "start") throw invalidMotionIntent("kind is invalid");
  if (
    intent.lifecycle !== undefined &&
    intent.lifecycle !== "enter" &&
    intent.lifecycle !== "exit"
  ) {
    throw invalidMotionIntent("lifecycle is invalid");
  }
  assertPropertyMap(intent.from, "from");
  assertPropertyMap(intent.to, "to");
  assertMotionCompilation(intent.motion);
}

function assertSliceHandle(value: unknown): asserts value is SliceHandle {
  const handle = recordValue(value, "handle");
  unsignedBigInt(handle.session, "handle session");
  unsignedBigInt(handle.node, "handle node");
  unsignedBigInt(handle.generation, "handle generation");
}

function assertPropertyMap(value: unknown, label: string): void {
  if (!isUnknownMap(value)) throw invalidMotionIntent(`${label} styles are not a Map`);
  for (const [name, property] of value) {
    stringValue(name, `${label} style name`);
    assertSlicePropertyValue(property, `${label} style ${name}`);
  }
}

function assertSlicePropertyValue(
  value: unknown,
  label: string,
): asserts value is SlicePropertyValue {
  const property = recordValue(value, label);
  switch (property.kind) {
    case "bool":
      booleanValue(property.value, `${label} boolean`);
      return;
    case "integer":
      signedBigInt(property.value, `${label} integer`);
      return;
    case "text":
      stringValue(property.value, `${label} text`);
      return;
    case "gradient":
    case "shadow":
      try {
        validatePropertyValue(property);
      } catch (cause: unknown) {
        throw invalidMotionIntent(`${label} rich paint is invalid`, cause);
      }
      return;
    case "bytes":
      if (!isNativeUint8Array(property.value)) {
        throw invalidMotionIntent(`${label} bytes are not a Uint8Array`);
      }
      if (!Reflect.set(property, "value", new Uint8ArrayConstructor(property.value))) {
        throw invalidMotionIntent(`${label} bytes could not be detached`);
      }
      return;
    default:
      throw invalidMotionIntent(`${label} kind is invalid`);
  }
}

function assertMotionCompilation(value: unknown): asserts value is MotionCompilation {
  const motion = recordValue(value, "compilation");
  enumValue(motion.policy, ["full", "reduced", "disabled"], "motion policy");
  for (const transition of arrayValue(motion.transitions, "transitions")) {
    assertMotionTransition(transition);
  }
  for (const keyframes of arrayValue(motion.keyframes, "keyframes")) {
    assertMotionKeyframes(keyframes);
  }
  for (const animation of arrayValue(motion.animations, "animations")) {
    assertMotionAnimation(animation);
  }
  assertDiagnostics(motion.diagnostics, "motion diagnostics");
}

function assertMotionTransition(value: unknown): void {
  const transition = recordValue(value, "transition");
  for (const property of arrayValue(transition.properties, "transition properties")) {
    assertMotionProperty(property);
  }
  assertMotionTiming(transition.timing);
  enumValue(transition.status, ["enabled", "simplified", "disabled"], "transition status");
  assertDiagnostics(transition.diagnostics, "transition diagnostics");
}

function assertMotionProperty(value: unknown): void {
  const property = recordValue(value, "compiled property");
  safeInteger(property.id, "compiled property id", 0);
  stringValue(property.name, "compiled property name");
  enumValue(property.mode, ["interpolated", "discrete"], "compiled property mode");
  stringValue(property.valueKind, "compiled property value kind");
  stringValue(property.invalidation, "compiled property invalidation");
}

function assertMotionTiming(value: unknown): void {
  const timing = recordValue(value, "timing");
  safeInteger(timing.durationMs, "timing duration", 0, MAX_MOTION_DURATION_MS);
  safeInteger(timing.delayMs, "timing delay", 0, MAX_MOTION_DELAY_MS);
  assertMotionEasing(timing);
  if (timing.repeat !== null) {
    safeInteger(timing.repeat, "timing repeat", 0, MAX_MOTION_REPEAT);
  }
  booleanValue(timing.infinite, "timing infinite");
  if (timing.infinite !== (timing.repeat === null)) {
    throw invalidMotionIntent("timing repeat and infinite fields disagree");
  }
  enumValue(timing.fill, ["none", "backwards", "forwards", "both"], "timing fill");
  enumValue(
    timing.direction,
    ["normal", "reverse", "alternate", "alternate-reverse"],
    "timing direction",
  );
  enumValue(timing.playState, ["running", "paused"], "timing play state");
}

function assertMotionEasing(timing: Readonly<Record<string, unknown>>): void {
  switch (timing.easing) {
    case "cubic-bezier":
      if (timing.steps !== null) throw invalidMotionIntent("cubic-bezier timing contains steps");
      nullableRecord(timing.cubicBezier, "timing cubic bezier", assertCubicBezier);
      if (timing.cubicBezier === null) {
        throw invalidMotionIntent("cubic-bezier timing is missing points");
      }
      return;
    case "steps":
      if (timing.cubicBezier !== null) throw invalidMotionIntent("steps timing contains a curve");
      nullableRecord(timing.steps, "timing steps", assertSteps);
      if (timing.steps === null) throw invalidMotionIntent("steps timing is missing metadata");
      return;
    default:
      enumValue(
        timing.easing,
        ["linear", "ease", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"],
        "timing easing",
      );
      if (timing.cubicBezier !== null || timing.steps !== null) {
        throw invalidMotionIntent("named easing contains structured metadata");
      }
  }
}

function assertCubicBezier(value: Readonly<Record<string, unknown>>): void {
  safeInteger(value.x1, "cubic bezier x1", 0, 10_000);
  safeInteger(value.y1, "cubic bezier y1", -10_000, 20_000);
  safeInteger(value.x2, "cubic bezier x2", 0, 10_000);
  safeInteger(value.y2, "cubic bezier y2", -10_000, 20_000);
}

function assertSteps(value: Readonly<Record<string, unknown>>): void {
  safeInteger(value.count, "timing step count", 1, MAX_MOTION_STEPS);
  booleanValue(value.start, "timing step start");
}

function assertMotionKeyframes(value: unknown): void {
  const keyframes = recordValue(value, "compiled keyframes");
  stringValue(keyframes.name, "compiled keyframes name");
  for (const frame of arrayValue(keyframes.frames, "compiled keyframes frames")) {
    assertMotionKeyframe(frame);
  }
  for (const property of arrayValue(keyframes.properties, "compiled keyframes properties")) {
    assertMotionProperty(property);
  }
  assertDiagnostics(keyframes.diagnostics, "compiled keyframes diagnostics");
}

function assertMotionKeyframe(value: unknown): void {
  const frame = recordValue(value, "compiled keyframe");
  finiteNumber(frame.offset, "compiled keyframe offset");
  for (const declaration of arrayValue(frame.declarations, "keyframe declarations")) {
    assertMotionValue(declaration);
  }
}

function assertMotionValue(value: unknown): void {
  const compiled = recordValue(value, "compiled value");
  assertMotionProperty(compiled.property);
  stringValue(compiled.kind, "compiled value kind");
  nullableBoolean(compiled.boolean, "compiled boolean");
  nullableString(compiled.integer, "compiled integer");
  nullableString(compiled.raw, "compiled raw value");
  nullableNumber(compiled.scale, "compiled scale");
  nullableString(compiled.numerator, "compiled numerator");
  nullableString(compiled.denominator, "compiled denominator");
  nullableRecord(compiled.length, "compiled length", assertMotionLength);
  nullableRecord(compiled.color, "compiled color", assertMotionColor);
  nullableRecord(compiled.semanticColor, "compiled semantic color", assertSemanticColor);
  nullableString(compiled.text, "compiled text");
  assertNullableBytes(compiled.bytes);
  nullableString(compiled.enumeration, "compiled enumeration");
}

function assertMotionLength(value: Readonly<Record<string, unknown>>): void {
  stringValue(value.kind, "compiled length kind");
  nullableNumber(value.value, "compiled length value");
  nullableNumber(value.grow, "compiled length grow");
  nullableNumber(value.shrink, "compiled length shrink");
}

function assertMotionColor(value: Readonly<Record<string, unknown>>): void {
  finiteNumber(value.red, "compiled color red");
  finiteNumber(value.green, "compiled color green");
  finiteNumber(value.blue, "compiled color blue");
  finiteNumber(value.alpha, "compiled color alpha");
}

function assertSemanticColor(value: Readonly<Record<string, unknown>>): void {
  stringValue(value.kind, "compiled semantic color kind");
  nullableString(value.name, "compiled semantic color name");
}

function assertNullableBytes(value: unknown): void {
  if (value === null) return;
  for (const byte of arrayValue(value, "compiled bytes")) {
    safeInteger(byte, "compiled byte", 0, 255);
  }
}

function assertMotionAnimation(value: unknown): void {
  const animation = recordValue(value, "compiled animation");
  stringValue(animation.name, "compiled animation name");
  assertMotionTiming(animation.timing);
  enumValue(animation.status, ["enabled", "simplified", "disabled"], "compiled animation status");
  assertMotionKeyframes(animation.keyframes);
  assertDiagnostics(animation.diagnostics, "compiled animation diagnostics");
}

function assertDiagnostics(value: unknown, label: string): void {
  for (const candidate of arrayValue(value, label)) {
    const diagnostic = recordValue(candidate, label);
    stringValue(diagnostic.code, `${label} code`);
    nullableString(diagnostic.property, `${label} property`);
    stringValue(diagnostic.detail, `${label} detail`);
  }
}

function assertPlainSnapshotGraph(
  value: unknown,
  seen: WeakSet<object>,
  active: WeakSet<object>,
): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw invalidMotionIntent("contains a non-finite number");
    return;
  }
  if (typeof value === "bigint" || isNativeUint8Array(value)) return;
  if (typeof value !== "object") throw invalidMotionIntent("contains a non-data value");
  if (active.has(value)) throw invalidMotionIntent("contains a cycle");
  if (seen.has(value)) return;
  seen.add(value);
  active.add(value);
  if (isUnknownMap(value)) {
    const entries: IterableIterator<[unknown, unknown]> = Map.prototype.entries.call(value);
    for (const [key, entry] of entries) {
      assertPlainSnapshotGraph(key, seen, active);
      assertPlainSnapshotGraph(entry, seen, active);
    }
  } else {
    if (!Array.isArray(value)) {
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null)
        throw invalidMotionIntent("contains a non-plain object");
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") throw invalidMotionIntent("contains a symbol property");
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor))
        throw invalidMotionIntent("contains an accessor property");
      assertPlainSnapshotGraph(descriptor.value as unknown, seen, active);
    }
  }
  active.delete(value);
}

function freezeMotionSnapshot<Value>(value: Value, seen: WeakSet<object>): Value {
  if (value === null || typeof value !== "object" || isNativeUint8Array(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (isUnknownMap(value)) {
    for (const [key, entry] of value) {
      freezeMotionSnapshot(key, seen);
      freezeMotionSnapshot(entry, seen);
    }
  } else {
    const record = unknownRecord(value);
    for (const key of Reflect.ownKeys(record)) freezeMotionSnapshot(record[key], seen);
  }
  return freeze(value);
}

function recordValue(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (
    !isUnknownRecord(value) ||
    Array.isArray(value) ||
    isUnknownMap(value) ||
    isNativeUint8Array(value)
  ) {
    throw invalidMotionIntent(`${label} is not an object`);
  }
  return value;
}

function unknownRecord(value: object): Readonly<Record<PropertyKey, unknown>> {
  if (!isUnknownRecord(value)) throw invalidMotionIntent("contains a non-record object");
  return value;
}

function isUnknownRecord(value: unknown): value is Readonly<Record<PropertyKey, unknown>> {
  return value !== null && typeof value === "object";
}

function arrayValue(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw invalidMotionIntent(`${label} is not an array`);
  return value;
}

function isUnknownMap(value: unknown): value is ReadonlyMap<unknown, unknown> {
  return value instanceof Map;
}

function stringValue(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string") throw invalidMotionIntent(`${label} is not a string`);
}

function booleanValue(value: unknown, label: string): asserts value is boolean {
  if (typeof value !== "boolean") throw invalidMotionIntent(`${label} is not a boolean`);
}

function finiteNumber(value: unknown, label: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidMotionIntent(`${label} is not a finite number`);
  }
}

function safeInteger(value: unknown, label: string, minimum: number, maximum?: number): void {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    (maximum !== undefined && value > maximum)
  ) {
    throw invalidMotionIntent(`${label} is not a bounded integer`);
  }
}

function unsignedBigInt(value: unknown, label: string): asserts value is bigint {
  if (typeof value !== "bigint" || value <= 0n || value > MAX_U64) {
    throw invalidMotionIntent(`${label} is not a non-zero uint64`);
  }
}

function signedBigInt(value: unknown, label: string): asserts value is bigint {
  if (typeof value !== "bigint" || value < MIN_I64 || value > MAX_I64) {
    throw invalidMotionIntent(`${label} is not an int64`);
  }
}

function nullableString(value: unknown, label: string): void {
  if (value !== null) stringValue(value, label);
}

function nullableBoolean(value: unknown, label: string): void {
  if (value !== null) booleanValue(value, label);
}

function nullableNumber(value: unknown, label: string): void {
  if (value !== null) finiteNumber(value, label);
}

function nullableRecord(
  value: unknown,
  label: string,
  validate: (record: Readonly<Record<string, unknown>>) => void,
): void {
  if (value !== null) validate(recordValue(value, label));
}

function enumValue(value: unknown, choices: readonly string[], label: string): void {
  if (typeof value !== "string" || !choices.includes(value)) {
    throw invalidMotionIntent(`${label} is invalid`);
  }
}

function invalidMotionIntent(detail: string, cause?: unknown): TypeError {
  return new TypeError(`native reconciler returned invalid motion intents: ${detail}`, { cause });
}
