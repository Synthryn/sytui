import { types as nodeTypes } from "node:util";

import type { NativeCommitContext, NativeCommitSubmission } from "./native.ts";
import { patchStep } from "../runtime/array-patch.ts";
import { isNonEmptyString } from "../runtime/guards.ts";
import { patchedArray, type ListEdit } from "../runtime/list-edit.ts";

// Match the native 16 MiB resident-work ceiling; inner batches retain their wire bounds.
export const MAX_NATIVE_MUTATION_COMMIT_BYTES = 16 * 1024 * 1024;
export const MAX_NATIVE_RECOVERY_RETAINED_BYTES = MAX_NATIVE_MUTATION_COMMIT_BYTES;
/**
 * Bounds detached metadata retained while a recovery barrier is open. A commit context costs about
 * 430 graph bytes per retained node (target binding plus style state), so a 40,000-node document
 * needs 17 MB: the bound is four times the raw byte ceiling.
 */
export const MAX_NATIVE_RECOVERY_GRAPH_BYTES = 4 * MAX_NATIVE_RECOVERY_RETAINED_BYTES;

const SNAPSHOT_NODE_BYTES = 16;
const SNAPSHOT_SCALAR_BYTES = 8;
const MAX_NATIVE_RECOVERY_BIGINT = (1n << 64n) - 1n;

const TYPED_ARRAY_BYTE_LENGTH_GETTER = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength",
)?.["get"];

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
  "contrast",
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

const VALID_COMMIT_CONTEXTS = new WeakSet<object>();
// Frozen style-state arrays that passed validation; the elements of a frozen clone cannot change.
const VALID_STYLE_STATE_COLLECTIONS = new WeakSet<object>();
// The same for their entries, which the array of the next commit shares.
const VALID_STYLE_STATES = new WeakSet<object>();
const FROZEN_SNAPSHOT_ROOTS = new WeakMap<object, number>();
const NATIVE_COMMIT_SUBMISSION_METADATA = new WeakMap<object, NativeCommitSubmissionMetadata>();

interface NativeRecoverySubmissionParts {
  readonly rawBytes: boolean;
  readonly bytes: Uint8Array;
  readonly context: unknown;
}

export interface NativeCommitRecoverySnapshot {
  readonly submission: NativeCommitSubmission | Uint8Array;
  readonly recoveryFor: string;
}

// Reads the typed array's own length slot, so an overridden `byteLength` is ignored.
export function nativeCommitSubmissionByteLength(
  submission: NativeCommitSubmission | Uint8Array,
): number | null {
  const parts = readNativeRecoverySubmission(submission);
  return parts === null ? null : intrinsicByteLength(parts.bytes);
}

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

export function snapshotNativeCommitSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmissionSnapshot {
  const known = NATIVE_COMMIT_SUBMISSION_METADATA.get(submission);
  if (known !== undefined) return known;
  const parts = readNativeRecoverySubmission(submission);
  if (parts === null) throw new TypeError("native recovery submission is malformed");
  const byteLength = intrinsicByteLength(parts.bytes);
  if (byteLength === null || byteLength === 0 || byteLength > MAX_NATIVE_MUTATION_COMMIT_BYTES) {
    throw new RangeError("native recovery submission exceeds its logical commit limit");
  }
  const bytes = new Uint8Array(parts.bytes);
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
    canonical = Object.freeze({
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
  NATIVE_COMMIT_SUBMISSION_METADATA.set(canonical, metadata);
  return metadata;
}

export function cloneNativeCommitSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmission | Uint8Array {
  return cloneNativeCommitSubmissionWithSize(submission).submission;
}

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
    return { value: new Uint8Array(submission), graphBytes: 0 };
  }
  const bytes = new Uint8Array(submission.bytes);
  const context =
    submission.context === undefined
      ? undefined
      : cloneNativeCommitContextWithSize(submission.context);
  return {
    value: Object.freeze({
      bytes,
      ...(context === undefined ? {} : { context: context.value }),
    }),
    graphBytes: context?.graphBytes ?? 0,
  };
}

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

export function cloneNativeSnapshot<Value>(value: Value): Value;
export function cloneNativeSnapshot(value: unknown): unknown;
export function cloneNativeSnapshot(value: unknown): unknown {
  return cloneNativeSnapshotWithSize(value).value;
}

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
    new WeakMap<object, object>(),
    new WeakSet<object>(),
    budget,
    0,
  );
  if (typeof snapshot === "object" && snapshot !== null && !budget.hasBytes) {
    FROZEN_SNAPSHOT_ROOTS.set(snapshot, budget.graphBytes);
  }
  return { value: snapshot, graphBytes: budget.graphBytes };
}

/** What the index keys of an array of `length` entries cost as a graph. */
function indexKeyBytes(length: number): number {
  let bytes = 0;
  for (let from = 0, until = 10, digits = 1; from < length; from = until, until *= 10) {
    bytes += (Math.min(length, until) - from) * digits * 2;
    digits += 1;
  }
  return bytes;
}

/**
 * `cloneNativeSnapshot` of the list `edit` makes of `base` with `entries` at its fresh positions;
 * `base` itself when they are those it has there. The other entries are shared without a look at
 * them when `base` and the new ones are such snapshots already.
 */
export function editNativeSnapshot<Entry extends object>(
  base: readonly Entry[],
  edit: ListEdit,
  entries: readonly Entry[],
): readonly Entry[] {
  const list = patchedArray(base, edit, entries);
  const before = FROZEN_SNAPSHOT_ROOTS.get(base);
  if (list === base) return before === undefined ? cloneNativeSnapshot(base) : base;
  const costOf = (held: readonly (Entry | undefined)[]): number =>
    held.reduce(
      (bytes, entry) =>
        bytes + ((entry === undefined ? undefined : FROZEN_SNAPSHOT_ROOTS.get(entry)) ?? NaN),
      0,
    );
  const graphBytes =
    (before ?? NaN) -
    costOf(edit.gone.map((position) => base[position])) +
    costOf(entries) +
    indexKeyBytes(list.length) -
    indexKeyBytes(base.length);
  if (
    !(graphBytes <= MAX_NATIVE_RECOVERY_GRAPH_BYTES) ||
    list.length > MAX_NATIVE_RECOVERY_ARRAY_LENGTH
  ) {
    return cloneNativeSnapshot(list);
  }
  FROZEN_SNAPSHOT_ROOTS.set(list, graphBytes);
  return list;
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
  if (value === null || typeof value !== "object" || nodeTypes.isProxy(value)) return false;
  if (TYPED_ARRAY_BYTE_LENGTH_GETTER === undefined) return false;
  // Internal-slot brand check first: ordinary records and arrays never reach the throwing getter.
  if (!nodeTypes.isUint8Array(value)) return false;
  try {
    const byteLength: unknown = Reflect.apply(TYPED_ARRAY_BYTE_LENGTH_GETTER, value, []);
    return (
      typeof byteLength === "number" &&
      Number.isSafeInteger(byteLength) &&
      byteLength >= 0 &&
      value instanceof Uint8Array
    );
  } catch {
    // A throwing intrinsic read means the value is not a genuine Uint8Array.
    return false;
  }
}

function intrinsicByteLength(value: Uint8Array): number | null {
  if (!isIntrinsicUint8Array(value) || TYPED_ARRAY_BYTE_LENGTH_GETTER === undefined) return null;
  const byteLength: unknown = Reflect.apply(TYPED_ARRAY_BYTE_LENGTH_GETTER, value, []);
  return typeof byteLength === "number" && Number.isSafeInteger(byteLength) ? byteLength : null;
}

function isPlainRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object" || nodeTypes.isProxy(value)) return false;
  if (Array.isArray(value)) return false;
  try {
    const prototype = Reflect.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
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
    const keys = Reflect.ownKeys(value);
    if (keys.length < required.length || keys.length > required.length + optional.length) {
      return false;
    }
    for (const key of required) {
      if (!keys.includes(key)) return false;
    }
    for (const key of keys) {
      if (typeof key !== "string" || (!required.includes(key) && !optional.includes(key))) {
        return false;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !Object.hasOwn(descriptor, "value") ||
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
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !Object.hasOwn(descriptor, "value") ||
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
    if (!Number.isFinite(value))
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
  if (nodeTypes.isProxy(value)) throw new TypeError("native recovery snapshot contains a proxy");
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
    const clone = new Uint8Array(value);
    seen.set(value, clone);
    return clone;
  }
  const prototype = Reflect.getPrototypeOf(value);
  if (Array.isArray(value)) {
    if (prototype !== Array.prototype) {
      throw new TypeError("native recovery snapshot array prototype is invalid");
    }
    return cloneImmutableArray(value, seen, active, budget, depth);
  }
  if (prototype !== Object.prototype && prototype !== null) {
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
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_NATIVE_RECOVERY_GRAPH_BYTES) {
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
    !Number.isSafeInteger(lengthValue) ||
    lengthValue < 0 ||
    lengthValue > MAX_NATIVE_RECOVERY_ARRAY_LENGTH
  ) {
    throw new TypeError("native recovery snapshot array length is invalid");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== lengthValue + 1) {
    throw new TypeError("native recovery snapshot array has unexpected properties");
  }
  const clone: unknown[] = [];
  clone.length = lengthValue;
  seen.set(value, clone);
  active.add(value);
  try {
    for (let index = 0; index < lengthValue; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        descriptor === undefined ||
        !Object.hasOwn(descriptor, "value") ||
        descriptor.enumerable !== true ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        throw new TypeError("native recovery snapshot array is sparse or accessor-backed");
      }
      chargeSnapshotGraph(budget, String(index).length * 2);
      clone[index] = cloneImmutableValue(descriptor.value, seen, active, budget, depth + 1);
    }
  } finally {
    active.delete(value);
  }
  return Object.freeze(clone);
}

function cloneImmutableRecord(
  value: object,
  nullPrototype: boolean,
  seen: WeakMap<object, object>,
  active: WeakSet<object>,
  budget: NativeRecoverySnapshotBudget,
  depth: number,
): Readonly<Record<string, unknown>> {
  const keys = Reflect.ownKeys(value);
  if (keys.length > MAX_NATIVE_RECOVERY_OBJECT_KEYS) {
    throw new TypeError("native recovery snapshot object has too many properties");
  }
  const clone: Record<string, unknown> = {};
  if (nullPrototype) Object.setPrototypeOf(clone, null);
  seen.set(value, clone);
  active.add(value);
  try {
    for (const key of keys) {
      if (typeof key !== "string") {
        throw new TypeError("native recovery snapshot contains a symbol key");
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !Object.hasOwn(descriptor, "value") ||
        descriptor.enumerable !== true ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        throw new TypeError("native recovery snapshot contains an accessor");
      }
      chargeSnapshotGraph(budget, key.length * 2);
      Object.defineProperty(clone, key, {
        configurable: true,
        enumerable: true,
        value: cloneImmutableValue(descriptor.value, seen, active, budget, depth + 1),
        writable: true,
      });
    }
  } finally {
    active.delete(value);
  }
  return Object.freeze(clone);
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

function isOptionalContrast(value: unknown): boolean {
  return value === undefined || value === "more" || value === "less";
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
    isOptionalContrast(optionalDataProperty(value, "contrast")) &&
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
    isValidStyleStateCollection(styleStates) &&
    isValidTextSelection(selection) &&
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
  const frozen = FROZEN_SNAPSHOT_ROOTS.has(value);
  for (const state of frozen ? uncheckedStates(value) : value) {
    if (!isValidStyleState(state)) return false;
  }
  if (frozen) VALID_STYLE_STATE_COLLECTIONS.add(value);
  return true;
}

/** The states of a frozen list that were not in the valid one it was made from, or all. */
function uncheckedStates(value: readonly unknown[]): readonly unknown[] {
  const patch = patchStep(value);
  return patch === undefined || !VALID_STYLE_STATE_COLLECTIONS.has(patch.base)
    ? value
    : patch.changed.map((position) => value[position]);
}

function isValidStyleState(state: unknown): boolean {
  if (typeof state === "object" && state !== null && VALID_STYLE_STATES.has(state)) return true;
  if (
    !isPlainRecord(state) ||
    !isNonEmptyString(optionalDataProperty(state, "node")) ||
    !isNonEmptyString(optionalDataProperty(state, "generation")) ||
    !isValidKeyValueStates(optionalDataProperty(state, "dataStates")) ||
    !isValidKeyValueStates(optionalDataProperty(state, "aria")) ||
    !isValidMarkerNames(optionalDataProperty(state, "groups")) ||
    !isValidMarkerNames(optionalDataProperty(state, "peers")) ||
    !isValidContainer(optionalDataProperty(state, "container")) ||
    !isValidDirection(optionalDataProperty(state, "dir"))
  ) {
    return false;
  }
  if (FROZEN_SNAPSHOT_ROOTS.has(state)) VALID_STYLE_STATES.add(state);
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
      typeof text !== "string" ||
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
  if (!Array.isArray(value)) return false;
  const length = readDataProperty(value, "length");
  return (
    typeof length === "number" &&
    Number.isSafeInteger(length) &&
    length >= 0 &&
    length <= MAX_NATIVE_CONTEXT_COLLECTION_LENGTH
  );
}

export function isBoundedInteger(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}
