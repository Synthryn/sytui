import { types as nodeTypes } from "node:util";

import type { NativeCommitContext, NativeCommitSubmission } from "./native.ts";
import { isNonEmptyString } from "../runtime/guards.ts";

// Match the native 16 MiB resident-work ceiling; inner batches retain their wire bounds.
export const MAX_NATIVE_MUTATION_COMMIT_BYTES = 16 * 1024 * 1024;
export const MAX_NATIVE_RECOVERY_RETAINED_BYTES = MAX_NATIVE_MUTATION_COMMIT_BYTES;
/**
 * Bounds detached metadata retained while a recovery barrier is open. A commit context costs about
 * 430 graph bytes per retained node (target binding plus style state), so a 40,000-node document
 * needs 17 MB: the bound is four times the raw byte ceiling.
 */
export const MAX_NATIVE_RECOVERY_GRAPH_BYTES = 4 * MAX_NATIVE_RECOVERY_RETAINED_BYTES;

const ARRAY_IS_ARRAY = Array.isArray;
const ARRAY_INCLUDES = (array: readonly unknown[], value: unknown): boolean =>
  Array.prototype.includes.call(array, value);
const ARRAY_PROTOTYPE = Array.prototype;
const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_FREEZE = Object.freeze;
const OBJECT_HAS_OWN_PROPERTY = (object: object, property: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(object, property);
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR: (
  object: object,
  property: PropertyKey,
) => PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor;
const REFLECT_APPLY = Reflect.apply;
const REFLECT_GET_PROTOTYPE_OF = Reflect.getPrototypeOf;
const OBJECT_PROTOTYPE = Object.prototype;
const OBJECT_SET_PROTOTYPE_OF = Object.setPrototypeOf;
const REFLECT_OWN_KEYS = Reflect.ownKeys;
const NUMBER_IS_FINITE = Number.isFinite;
const NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const STRING_FROM_NUMBER = String;
const UINT8_ARRAY_CONSTRUCTOR = Uint8Array;
const UINT8_ARRAY_PROTOTYPE = UINT8_ARRAY_CONSTRUCTOR.prototype;
const OBJECT_PROTOTYPE_IS_PROTOTYPE_OF = (value: object, prototype: object): boolean =>
  Object.prototype.isPrototypeOf.call(prototype, value);
const NODE_TYPES_IS_PROXY = nodeTypes.isProxy;
const NODE_TYPES_IS_UINT8_ARRAY = nodeTypes.isUint8Array;
const WEAK_MAP_CONSTRUCTOR = WeakMap;
const WEAK_SET_CONSTRUCTOR = WeakSet;
const SNAPSHOT_NODE_BYTES = 16;
const SNAPSHOT_SCALAR_BYTES = 8;
const MAX_NATIVE_RECOVERY_BIGINT = (1n << 64n) - 1n;

const TYPED_ARRAY_PROTOTYPE = REFLECT_GET_PROTOTYPE_OF(UINT8_ARRAY_PROTOTYPE) ?? OBJECT_PROTOTYPE;
const TYPED_ARRAY_BYTE_LENGTH_DESCRIPTOR = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(
  TYPED_ARRAY_PROTOTYPE,
  "byteLength",
);
const TYPED_ARRAY_BYTE_LENGTH_CANDIDATE: unknown = TYPED_ARRAY_BYTE_LENGTH_DESCRIPTOR?.["get"];
const TYPED_ARRAY_BYTE_LENGTH_GETTER: ((this: object) => number) | undefined = isByteLengthGetter(
  TYPED_ARRAY_BYTE_LENGTH_CANDIDATE,
)
  ? TYPED_ARRAY_BYTE_LENGTH_CANDIDATE
  : undefined;

const MAX_NATIVE_RECOVERY_ARRAY_LENGTH = 65_536;
const MAX_NATIVE_RECOVERY_OBJECT_KEYS = 65_536;
const MAX_NATIVE_RECOVERY_SNAPSHOT_DEPTH = 64;
const MAX_NATIVE_RECOVERY_SNAPSHOT_NODES = 1_048_576;
const MAX_NATIVE_RECOVERY_STRING_LENGTH = 4_194_304;
const MAX_NATIVE_CONTEXT_COLLECTION_LENGTH = 65_536;
const MAX_NATIVE_CONTEXT_DIMENSION = 65_535;
const MAX_NATIVE_STYLE_DATA_STATES = 32;
const MAX_NATIVE_STYLE_DATA_KEY_LENGTH = 64;
const MAX_NATIVE_STYLE_DATA_VALUE_LENGTH = 128;

const CONTEXT_REQUIRED_KEYS = [
  "sessionGeneration",
  "sceneRevision",
  "rootEpoch",
  "columns",
  "rows",
] as const;
const CONTEXT_OPTIONAL_KEYS = [
  "frame",
  "targetBindings",
  "overlays",
  "colorDepth",
  "noColor",
  "profile",
  "unicodeProfile",
  "capabilitySnapshot",
  "styleStates",
  "selection",
  "reducedMotion",
  "modes",
  "fullFrame",
  "recoveryOfTransaction",
  "revealFocus",
  "scroll",
  "dark",
  "hoverCapable",
] as const;
const SUBMISSION_REQUIRED_KEYS = ["bytes"] as const;
const SUBMISSION_OPTIONAL_KEYS = ["context"] as const;
const MISSING_DATA_PROPERTY = Symbol("sytui.native-recovery.missing-data-property");

export interface NativeRecoverySnapshotResult<Value> {
  readonly value: Value;
  readonly graphBytes: number;
}

export interface NativeCommitSubmissionSnapshot {
  readonly submission: NativeCommitSubmission | Uint8Array;
  readonly byteLength: number;
  readonly graphBytes: number;
}

interface NativeCommitSubmissionMetadata extends NativeCommitSubmissionSnapshot {
  /** Private pristine copy prepared before predicate or native admission can mutate bytes. */
  readonly pristineSubmission: NativeCommitSubmission | Uint8Array;
  readonly pristineGraphBytes: number;
}

const VALID_COMMIT_CONTEXTS = new WEAK_SET_CONSTRUCTOR<object>();
// Frozen style-state arrays that passed validation; the elements of a frozen clone cannot change.
const VALID_STYLE_STATE_COLLECTIONS = new WEAK_SET_CONSTRUCTOR<object>();
const FROZEN_SNAPSHOT_ROOTS = new WEAK_MAP_CONSTRUCTOR<object, number>();
const NATIVE_COMMIT_SUBMISSION_SNAPSHOTS = new WEAK_SET_CONSTRUCTOR<object>();
const NATIVE_COMMIT_SUBMISSION_METADATA = new WEAK_MAP_CONSTRUCTOR<
  object,
  NativeCommitSubmissionMetadata
>();

interface NativeRecoverySubmissionParts {
  readonly rawBytes: boolean;
  readonly bytes: Uint8Array;
  readonly context: unknown;
}

export interface NativeCommitRecoverySnapshot {
  readonly submission: NativeCommitSubmission | Uint8Array;
  readonly recoveryFor: string;
}

/** Return the intrinsic byte length without trusting an overridden property. */
export function nativeCommitSubmissionByteLength(
  submission: NativeCommitSubmission | Uint8Array,
): number | null {
  const parts = readNativeRecoverySubmission(submission);
  return parts === null ? null : intrinsicByteLength(parts.bytes);
}

/** Canonicalize a recovery envelope before it can reach native admission. */
export function snapshotNativeCommitRecovery(
  recovery: unknown,
  failedTransaction: string,
): NativeCommitRecoverySnapshot {
  if (isIntrinsicUint8Array(recovery)) {
    return Object.freeze({
      submission: snapshotNativeCommitSubmission(recovery).submission,
      recoveryFor: failedTransaction,
    });
  }
  if (!isPlainRecord(recovery) || !hasExactDataKeys(recovery, ["submission", "recoveryFor"], [])) {
    throw new TypeError("native recovery submission is malformed");
  }
  const submission = readDataProperty(recovery, "submission");
  const recoveryFor = readDataProperty(recovery, "recoveryFor");
  if (
    submission === MISSING_DATA_PROPERTY ||
    recoveryFor === MISSING_DATA_PROPERTY ||
    typeof recoveryFor !== "string"
  ) {
    throw new TypeError("native recovery submission is malformed");
  }
  if (recoveryFor !== failedTransaction) {
    throw new TypeError("native recovery submission is linked to a different transaction");
  }
  if (!isNativeCommitSubmissionValue(submission)) {
    throw new TypeError("native recovery submission is malformed");
  }
  return Object.freeze({
    submission: snapshotNativeCommitSubmission(submission).submission,
    recoveryFor,
  });
}

/** Return one detached submission snapshot and its bounded metadata cost. */
export function snapshotNativeCommitSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmissionSnapshot {
  if (isNativeCommitSubmissionSnapshot(submission)) {
    const metadata = NATIVE_COMMIT_SUBMISSION_METADATA.get(submission);
    if (metadata !== undefined) return metadata;
  }
  const parts = readNativeRecoverySubmission(submission);
  if (parts === null) throw new TypeError("native recovery submission is malformed");
  const byteLength = intrinsicByteLength(parts.bytes);
  if (byteLength === null || byteLength === 0 || byteLength > MAX_NATIVE_MUTATION_COMMIT_BYTES) {
    throw new RangeError("native recovery submission exceeds its logical commit limit");
  }
  const bytes = new UINT8_ARRAY_CONSTRUCTOR(parts.bytes);
  if (intrinsicByteLength(bytes) !== byteLength) {
    throw new TypeError("native recovery submission bytes changed while copying");
  }
  let canonical: NativeCommitSubmission | Uint8Array;
  let graphBytes = 0;
  if (parts.rawBytes) {
    canonical = bytes;
  } else {
    const context =
      parts.context === undefined ? undefined : cloneNativeCommitContextWithSize(parts.context);
    graphBytes = context?.graphBytes ?? 0;
    canonical = OBJECT_FREEZE({
      bytes,
      ...(context === undefined ? {} : { context: context.value }),
    });
  }
  const pristine = cloneCanonicalSubmissionWithSize(canonical);
  const metadata = Object.freeze({
    submission: canonical,
    byteLength,
    graphBytes,
    pristineSubmission: pristine.value,
    pristineGraphBytes: pristine.graphBytes,
  });
  const object = canonical as object;
  NATIVE_COMMIT_SUBMISSION_SNAPSHOTS.add(object);
  NATIVE_COMMIT_SUBMISSION_METADATA.set(object, metadata);
  return metadata;
}

/** Test whether a submission was detached by this module. */
function isNativeCommitSubmissionSnapshot(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && NATIVE_COMMIT_SUBMISSION_SNAPSHOTS.has(value)
  );
}

/** Clone a queued submission before it can cross an asynchronous recovery turn. */
export function cloneNativeCommitSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmission | Uint8Array {
  return cloneNativeCommitSubmissionWithSize(submission).submission;
}

/** Clone a pristine submission and report the cost of that detached copy. */
function cloneNativeCommitSubmissionWithSize(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmissionSnapshot {
  const metadata = getNativeCommitSubmissionMetadata(submission);
  const copy = cloneCanonicalSubmissionWithSize(metadata.pristineSubmission);
  return Object.freeze({
    submission: copy.value,
    byteLength: metadata.byteLength,
    graphBytes: copy.graphBytes,
  });
}

function getNativeCommitSubmissionMetadata(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmissionMetadata {
  const snapshot = snapshotNativeCommitSubmission(submission);
  const metadata = NATIVE_COMMIT_SUBMISSION_METADATA.get(snapshot.submission);
  if (metadata === undefined) throw new TypeError("native recovery submission snapshot is missing");
  return metadata;
}

function cloneCanonicalSubmissionWithSize(
  submission: NativeCommitSubmission | Uint8Array,
): NativeRecoverySnapshotResult<NativeCommitSubmission | Uint8Array> {
  if (isIntrinsicUint8Array(submission)) {
    return { value: new UINT8_ARRAY_CONSTRUCTOR(submission), graphBytes: 0 };
  }
  const bytes = new UINT8_ARRAY_CONSTRUCTOR(submission.bytes);
  const context =
    submission.context === undefined
      ? undefined
      : cloneNativeCommitContextWithSize(submission.context);
  return {
    value: OBJECT_FREEZE({
      bytes,
      ...(context === undefined ? {} : { context: context.value }),
    }),
    graphBytes: context?.graphBytes ?? 0,
  };
}

/** Deeply clone the native context, rejecting accessors, proxies, and cycles. */
export function cloneNativeCommitContext(context: unknown): NativeCommitContext {
  return cloneNativeCommitContextWithSize(context).value;
}

function cloneNativeCommitContextWithSize(
  context: unknown,
): NativeRecoverySnapshotResult<NativeCommitContext> {
  const { value, graphBytes } = cloneNativeSnapshotWithSize(context);
  // A frozen snapshot root cannot change, so one validation holds for every later reuse.
  if (!isValidatedCommitContext(value)) {
    if (!isNativeCommitContext(value)) {
      throw new TypeError("native recovery commit context is malformed");
    }
    VALID_COMMIT_CONTEXTS.add(value);
  }
  return { value, graphBytes };
}

function isValidatedCommitContext(value: unknown): value is NativeCommitContext {
  return typeof value === "object" && value !== null && VALID_COMMIT_CONTEXTS.has(value);
}

/** Deeply clone immutable host evidence with bounded traversal. */
export function cloneNativeSnapshot<Value>(value: Value): Value;
export function cloneNativeSnapshot(value: unknown): unknown;
export function cloneNativeSnapshot(value: unknown): unknown {
  return cloneNativeSnapshotWithSize(value).value;
}

/** Deeply clone recovery evidence while reporting its bounded graph cost. */
export function cloneNativeSnapshotWithSize<Value>(
  value: Value,
): NativeRecoverySnapshotResult<Value>;
export function cloneNativeSnapshotWithSize(value: unknown): NativeRecoverySnapshotResult<unknown>;
export function cloneNativeSnapshotWithSize(value: unknown): NativeRecoverySnapshotResult<unknown> {
  // Roots produced below are deeply frozen and byte-free, so re-cloning one is an identity
  // reuse that charges the same graph cost instead of a second O(tree) walk.
  if (typeof value === "object" && value !== null) {
    const frozenCost = FROZEN_SNAPSHOT_ROOTS.get(value);
    if (frozenCost !== undefined) return { value, graphBytes: frozenCost };
  }
  const budget = {
    remainingNodes: MAX_NATIVE_RECOVERY_SNAPSHOT_NODES,
    graphBytes: 0,
    hasBytes: false,
  };
  const snapshot = cloneImmutableValue(
    value,
    new WEAK_MAP_CONSTRUCTOR<object, object>(),
    new WEAK_SET_CONSTRUCTOR<object>(),
    budget,
    0,
  );
  if (typeof snapshot === "object" && snapshot !== null && !budget.hasBytes) {
    FROZEN_SNAPSHOT_ROOTS.set(snapshot, budget.graphBytes);
  }
  return { value: snapshot, graphBytes: budget.graphBytes };
}

function readNativeRecoverySubmission(value: unknown): NativeRecoverySubmissionParts | null {
  if (isIntrinsicUint8Array(value)) {
    return { rawBytes: true, bytes: value, context: undefined };
  }
  if (
    !isPlainRecord(value) ||
    !hasExactDataKeys(value, SUBMISSION_REQUIRED_KEYS, SUBMISSION_OPTIONAL_KEYS)
  ) {
    return null;
  }
  const bytes = readDataProperty(value, "bytes");
  if (bytes === MISSING_DATA_PROPERTY || !isIntrinsicUint8Array(bytes)) return null;
  const context = readDataProperty(value, "context");
  return {
    rawBytes: false,
    bytes,
    context: context === MISSING_DATA_PROPERTY ? undefined : context,
  };
}

function isNativeCommitSubmissionValue(
  value: unknown,
): value is NativeCommitSubmission | Uint8Array {
  return readNativeRecoverySubmission(value) !== null;
}

function isIntrinsicUint8Array(value: unknown): value is Uint8Array {
  if (value === null || typeof value !== "object" || NODE_TYPES_IS_PROXY(value)) return false;
  if (TYPED_ARRAY_BYTE_LENGTH_GETTER === undefined) return false;
  // Internal-slot brand check first: ordinary records and arrays never reach the throwing getter.
  if (!NODE_TYPES_IS_UINT8_ARRAY(value)) return false;
  try {
    const byteLength = REFLECT_APPLY(TYPED_ARRAY_BYTE_LENGTH_GETTER, value, []);
    return (
      typeof byteLength === "number" &&
      NUMBER_IS_SAFE_INTEGER(byteLength) &&
      byteLength >= 0 &&
      OBJECT_PROTOTYPE_IS_PROTOTYPE_OF(value, UINT8_ARRAY_PROTOTYPE)
    );
  } catch {
    // A throwing intrinsic read means the value is not a genuine Uint8Array.
    return false;
  }
}

function intrinsicByteLength(value: Uint8Array): number | null {
  if (!isIntrinsicUint8Array(value) || TYPED_ARRAY_BYTE_LENGTH_GETTER === undefined) return null;
  try {
    const byteLength = REFLECT_APPLY(TYPED_ARRAY_BYTE_LENGTH_GETTER, value, []);
    return typeof byteLength === "number" && NUMBER_IS_SAFE_INTEGER(byteLength) ? byteLength : null;
  } catch {
    // A throwing intrinsic getter means the length is unreadable.
    return null;
  }
}

function isPlainRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object" || NODE_TYPES_IS_PROXY(value)) return false;
  if (ARRAY_IS_ARRAY(value)) return false;
  try {
    const prototype = REFLECT_GET_PROTOTYPE_OF(value);
    return prototype === OBJECT_PROTOTYPE || prototype === null;
  } catch {
    // A throwing prototype read means the value is not plain data.
    return false;
  }
}

function hasExactDataKeys(
  value: object,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  try {
    const keys = REFLECT_OWN_KEYS(value);
    if (keys.length < required.length || keys.length > required.length + optional.length) {
      return false;
    }
    for (const key of required) {
      if (!ARRAY_INCLUDES(keys, key)) return false;
    }
    for (const key of keys) {
      if (
        typeof key !== "string" ||
        (!ARRAY_INCLUDES(required, key) && !ARRAY_INCLUDES(optional, key))
      ) {
        return false;
      }
      const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
      if (
        descriptor === undefined ||
        !OBJECT_HAS_OWN_PROPERTY(descriptor, "value") ||
        descriptor.enumerable !== true ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        return false;
      }
    }
    return true;
  } catch {
    // A throwing descriptor trap means the value is not a plain data object.
    return false;
  }
}

function readDataProperty(value: object, key: string): unknown {
  try {
    const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
    if (
      descriptor === undefined ||
      !OBJECT_HAS_OWN_PROPERTY(descriptor, "value") ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      return MISSING_DATA_PROPERTY;
    }
    return descriptor.value;
  } catch {
    // A throwing descriptor trap means the property is not a readable data property.
    return MISSING_DATA_PROPERTY;
  }
}

function cloneImmutableValue(
  value: unknown,
  seen: WeakMap<object, object>,
  active: WeakSet<object>,
  budget: NativeRecoverySnapshotBudget,
  depth: number,
): unknown {
  consumeSnapshotNode(budget, depth);
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean") {
    chargeSnapshotGraph(budget, SNAPSHOT_SCALAR_BYTES);
    return value;
  }
  if (typeof value === "string") {
    if (value.length > MAX_NATIVE_RECOVERY_STRING_LENGTH) {
      throw new TypeError("native recovery snapshot string is too long");
    }
    chargeSnapshotGraph(budget, value.length * 2);
    return value;
  }
  if (typeof value === "number") {
    if (!NUMBER_IS_FINITE(value))
      throw new TypeError("native recovery snapshot number is not finite");
    chargeSnapshotGraph(budget, SNAPSHOT_SCALAR_BYTES);
    return value;
  }
  if (typeof value === "bigint") {
    if (value < -MAX_NATIVE_RECOVERY_BIGINT || value > MAX_NATIVE_RECOVERY_BIGINT) {
      throw new TypeError("native recovery snapshot bigint is out of range");
    }
    chargeSnapshotGraph(budget, SNAPSHOT_SCALAR_BYTES);
    return value;
  }
  if (typeof value === "symbol" || typeof value === "function" || typeof value !== "object") {
    throw new TypeError("native recovery snapshot is not data");
  }
  if (NODE_TYPES_IS_PROXY(value)) throw new TypeError("native recovery snapshot contains a proxy");
  if (active.has(value)) throw new TypeError("native recovery snapshot contains a cycle");
  // A frozen clone made earlier is immutable, so a graph that holds one shares it instead of
  // walking it again; its recorded cost already includes the node charged above.
  const frozenCost = FROZEN_SNAPSHOT_ROOTS.get(value);
  if (frozenCost !== undefined) {
    chargeSnapshotGraph(budget, frozenCost - SNAPSHOT_NODE_BYTES);
    return value;
  }
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (isIntrinsicUint8Array(value)) {
    const byteLength = intrinsicByteLength(value);
    if (byteLength === null || byteLength > MAX_NATIVE_MUTATION_COMMIT_BYTES) {
      throw new TypeError("native recovery snapshot bytes are invalid");
    }
    budget.hasBytes = true;
    chargeSnapshotGraph(budget, byteLength);
    const clone = new UINT8_ARRAY_CONSTRUCTOR(value);
    seen.set(value, clone);
    return clone;
  }
  const prototype = REFLECT_GET_PROTOTYPE_OF(value);
  if (ARRAY_IS_ARRAY(value)) {
    if (prototype !== ARRAY_PROTOTYPE) {
      throw new TypeError("native recovery snapshot array prototype is invalid");
    }
    return cloneImmutableArray(value, seen, active, budget, depth);
  }
  if (prototype !== OBJECT_PROTOTYPE && prototype !== null) {
    throw new TypeError("native recovery snapshot contains a non-plain object");
  }
  return cloneImmutableRecord(value, prototype === null, seen, active, budget, depth);
}

interface NativeRecoverySnapshotBudget {
  remainingNodes: number;
  graphBytes: number;
  hasBytes: boolean;
}

function consumeSnapshotNode(budget: NativeRecoverySnapshotBudget, depth: number): void {
  if (depth > MAX_NATIVE_RECOVERY_SNAPSHOT_DEPTH || budget.remainingNodes <= 0) {
    throw new TypeError("native recovery snapshot exceeds its traversal limit");
  }
  budget.remainingNodes -= 1;
  chargeSnapshotGraph(budget, SNAPSHOT_NODE_BYTES);
}

function chargeSnapshotGraph(budget: NativeRecoverySnapshotBudget, bytes: number): void {
  if (!NUMBER_IS_SAFE_INTEGER(bytes) || bytes < 0 || bytes > MAX_NATIVE_RECOVERY_GRAPH_BYTES) {
    throw new TypeError("native recovery snapshot graph is too large");
  }
  if (budget.graphBytes > MAX_NATIVE_RECOVERY_GRAPH_BYTES - bytes) {
    throw new TypeError("native recovery snapshot graph exceeds its retention limit");
  }
  budget.graphBytes += bytes;
}

function cloneImmutableArray(
  value: object,
  seen: WeakMap<object, object>,
  active: WeakSet<object>,
  budget: NativeRecoverySnapshotBudget,
  depth: number,
): readonly unknown[] {
  const lengthValue = readDataProperty(value, "length");
  if (
    typeof lengthValue !== "number" ||
    !NUMBER_IS_SAFE_INTEGER(lengthValue) ||
    lengthValue < 0 ||
    lengthValue > MAX_NATIVE_RECOVERY_ARRAY_LENGTH
  ) {
    throw new TypeError("native recovery snapshot array length is invalid");
  }
  const keys = REFLECT_OWN_KEYS(value);
  if (keys.length !== lengthValue + 1) {
    throw new TypeError("native recovery snapshot array has unexpected properties");
  }
  const clone: unknown[] = [];
  clone.length = lengthValue;
  seen.set(value, clone);
  active.add(value);
  try {
    for (let index = 0; index < lengthValue; index += 1) {
      const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, STRING_FROM_NUMBER(index));
      if (
        descriptor === undefined ||
        !OBJECT_HAS_OWN_PROPERTY(descriptor, "value") ||
        descriptor.enumerable !== true ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        throw new TypeError("native recovery snapshot array is sparse or accessor-backed");
      }
      chargeSnapshotGraph(budget, STRING_FROM_NUMBER(index).length * 2);
      clone[index] = cloneImmutableValue(descriptor.value, seen, active, budget, depth + 1);
    }
  } finally {
    active.delete(value);
  }
  return OBJECT_FREEZE(clone);
}

function cloneImmutableRecord(
  value: object,
  nullPrototype: boolean,
  seen: WeakMap<object, object>,
  active: WeakSet<object>,
  budget: NativeRecoverySnapshotBudget,
  depth: number,
): Readonly<Record<string, unknown>> {
  const keys = REFLECT_OWN_KEYS(value);
  if (keys.length > MAX_NATIVE_RECOVERY_OBJECT_KEYS) {
    throw new TypeError("native recovery snapshot object has too many properties");
  }
  const clone: Record<string, unknown> = {};
  if (nullPrototype) OBJECT_SET_PROTOTYPE_OF(clone, null);
  seen.set(value, clone);
  active.add(value);
  try {
    for (const key of keys) {
      if (typeof key !== "string") {
        throw new TypeError("native recovery snapshot contains a symbol key");
      }
      const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
      if (
        descriptor === undefined ||
        !OBJECT_HAS_OWN_PROPERTY(descriptor, "value") ||
        descriptor.enumerable !== true ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        throw new TypeError("native recovery snapshot contains an accessor");
      }
      chargeSnapshotGraph(budget, key.length * 2);
      OBJECT_DEFINE_PROPERTY(clone, key, {
        configurable: true,
        enumerable: true,
        value: cloneImmutableValue(descriptor.value, seen, active, budget, depth + 1),
        writable: true,
      });
    }
  } finally {
    active.delete(value);
  }
  return OBJECT_FREEZE(clone);
}

function isNativeCommitContext(value: unknown): value is NativeCommitContext {
  if (
    !isPlainRecord(value) ||
    !hasExactDataKeys(value, CONTEXT_REQUIRED_KEYS, CONTEXT_OPTIONAL_KEYS)
  ) {
    return false;
  }
  if (!isValidContextRequiredFields(value)) return false;
  return isValidContextOptionalFields(value);
}

function isValidContextRequiredFields(value: object): boolean {
  return (
    isNonEmptyString(readDataProperty(value, "sessionGeneration")) &&
    isNonEmptyString(readDataProperty(value, "sceneRevision")) &&
    isNonEmptyString(readDataProperty(value, "rootEpoch")) &&
    isBoundedInteger(readDataProperty(value, "columns"), 1, MAX_NATIVE_CONTEXT_DIMENSION) &&
    isBoundedInteger(readDataProperty(value, "rows"), 1, MAX_NATIVE_CONTEXT_DIMENSION)
  );
}

function isValidContextOptionalFields(value: object): boolean {
  const frame = optionalDataProperty(value, "frame");
  const targetBindings = optionalDataProperty(value, "targetBindings");
  const overlays = optionalDataProperty(value, "overlays");
  const colorDepth = optionalDataProperty(value, "colorDepth");
  const profile = optionalDataProperty(value, "profile");
  const unicodeProfile = optionalDataProperty(value, "unicodeProfile");
  const capabilitySnapshot = optionalDataProperty(value, "capabilitySnapshot");
  const styleStates = optionalDataProperty(value, "styleStates");
  const selection = optionalDataProperty(value, "selection");
  const modes = optionalDataProperty(value, "modes");
  const fullFrame = optionalDataProperty(value, "fullFrame");
  const recoveryOfTransaction = optionalDataProperty(value, "recoveryOfTransaction");
  return (
    (frame === undefined || isNonEmptyString(frame)) &&
    (targetBindings === undefined || isBoundedArray(targetBindings)) &&
    (overlays === undefined || isBoundedArray(overlays)) &&
    (colorDepth === undefined ||
      colorDepth === "monochrome" ||
      colorDepth === "ansi16" ||
      colorDepth === "ansi256" ||
      colorDepth === "truecolor") &&
    areOptionalBooleans(value, [
      "noColor",
      "reducedMotion",
      "revealFocus",
      "dark",
      "hoverCapable",
    ]) &&
    (profile === undefined || isPlainRecord(profile)) &&
    (unicodeProfile === undefined ||
      unicodeProfile === "sytui-unicode-17-narrow-v1" ||
      unicodeProfile === "sytui-unicode-17-cjk-wide-v1") &&
    (capabilitySnapshot === undefined || isPlainRecord(capabilitySnapshot)) &&
    isValidContextStateFields(styleStates, selection) &&
    isValidScrollInput(optionalDataProperty(value, "scroll")) &&
    (modes === undefined || isPlainRecord(modes)) &&
    (fullFrame === undefined || typeof fullFrame === "boolean") &&
    (recoveryOfTransaction === undefined ||
      (isNonEmptyString(recoveryOfTransaction) && fullFrame === true))
  );
}

function isValidScrollInput(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isPlainRecord(value)) return false;
  const feel = optionalDataProperty(value, "feel");
  return (
    (feel === undefined || isPlainRecord(feel)) &&
    isBoundedArray(optionalDataProperty(value, "commands"))
  );
}

function areOptionalBooleans(value: object, names: readonly string[]): boolean {
  return names.every((name) => {
    const flag = optionalDataProperty(value, name);
    return flag === undefined || typeof flag === "boolean";
  });
}

function isValidContextStateFields(styleStates: unknown, selection: unknown): boolean {
  return isValidStyleStateCollection(styleStates) && isValidTextSelection(selection);
}

function isValidTextSelection(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isPlainRecord(value)) return false;
  for (const pointName of ["anchor", "extent"] as const) {
    const point = optionalDataProperty(value, pointName);
    if (!isPlainRecord(point)) return false;
    if (
      !isBoundedInteger(
        optionalDataProperty(point, "column"),
        0,
        MAX_NATIVE_CONTEXT_DIMENSION - 1,
      ) ||
      !isBoundedInteger(optionalDataProperty(point, "row"), 0, MAX_NATIVE_CONTEXT_DIMENSION - 1)
    )
      return false;
  }
  return true;
}

function isValidStyleStateCollection(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value === "object" && value !== null && VALID_STYLE_STATE_COLLECTIONS.has(value)) {
    return true;
  }
  if (!isBoundedArray(value) || value.length > MAX_NATIVE_CONTEXT_COLLECTION_LENGTH) return false;
  for (const state of value) {
    if (!isPlainRecord(state)) return false;
    if (
      !isNonEmptyString(optionalDataProperty(state, "node")) ||
      !isNonEmptyString(optionalDataProperty(state, "generation"))
    ) {
      return false;
    }
    if (
      !isValidKeyValueStates(optionalDataProperty(state, "dataStates")) ||
      !isValidKeyValueStates(optionalDataProperty(state, "aria")) ||
      !isValidMarkerNames(optionalDataProperty(state, "groups")) ||
      !isValidMarkerNames(optionalDataProperty(state, "peers")) ||
      !isValidContainer(optionalDataProperty(state, "container")) ||
      !isValidDirection(optionalDataProperty(state, "dir"))
    ) {
      return false;
    }
  }
  if (FROZEN_SNAPSHOT_ROOTS.has(value)) VALID_STYLE_STATE_COLLECTIONS.add(value);
  return true;
}

function isValidDirection(value: unknown): boolean {
  return value === undefined || value === "ltr" || value === "rtl";
}

function isValidKeyValueStates(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isBoundedArray(value) || value.length > MAX_NATIVE_STYLE_DATA_STATES) return false;
  for (const entry of value) {
    if (!isPlainRecord(entry)) return false;
    const key = optionalDataProperty(entry, "key");
    const text = optionalDataProperty(entry, "value");
    if (
      !isNonEmptyString(key) ||
      key.length > MAX_NATIVE_STYLE_DATA_KEY_LENGTH ||
      !isNonEmptyString(text) ||
      text.length > MAX_NATIVE_STYLE_DATA_VALUE_LENGTH
    ) {
      return false;
    }
  }
  return true;
}

/** Marker names may be empty (the bare `group`); they are bounded like data keys. */
function isValidMarkerName(value: unknown): boolean {
  return typeof value === "string" && value.length <= MAX_NATIVE_STYLE_DATA_KEY_LENGTH;
}

function isValidMarkerNames(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isBoundedArray(value) || value.length > MAX_NATIVE_STYLE_DATA_STATES) return false;
  return value.every((name) => isValidMarkerName(name));
}

function isValidContainer(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return isPlainRecord(value) && isValidMarkerName(optionalDataProperty(value, "name"));
}

function optionalDataProperty(value: object, key: string): unknown {
  const candidate = readDataProperty(value, key);
  return candidate === MISSING_DATA_PROPERTY ? undefined : candidate;
}

function isBoundedArray(value: unknown): value is readonly unknown[] {
  if (!ARRAY_IS_ARRAY(value)) return false;
  const length = readDataProperty(value, "length");
  return (
    typeof length === "number" &&
    NUMBER_IS_SAFE_INTEGER(length) &&
    length >= 0 &&
    length <= MAX_NATIVE_CONTEXT_COLLECTION_LENGTH
  );
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" &&
    NUMBER_IS_FINITE(value) &&
    NUMBER_IS_SAFE_INTEGER(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function isByteLengthGetter(value: unknown): value is (this: object) => number {
  return typeof value === "function";
}
