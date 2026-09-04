import { MAX_PIXEL_SURFACE_BYTES, type PixelSurfaceNativeRequest } from "./pixel-surface-types.ts";

const FREEZE = Object.freeze;
const NATIVE_SURFACES = new WeakSet<object>();
const NATIVE_SESSION_BINDINGS = new WeakMap<object, PixelSurfaceNativeSessionBinding>();
const NATIVE_SURFACE_BINDINGS = new WeakMap<object, PixelSurfaceNativeSessionBinding>();
const PENDING_RECEIPTS = new WeakMap<object, PixelSurfaceNativeReceiptRecord>();
const ACTIVE_RECEIPTS = new WeakMap<object, PixelSurfaceNativeReceiptRecord>();
const ACTIVE_RECEIPT_IDS = new WeakSet<object>();
const USED_RECEIPTS = new WeakSet<object>();
const PENDING_CLEANUPS = new WeakMap<object, PixelSurfaceCleanupRecord>();
const USED_CLEANUPS = new WeakSet<object>();

export interface PixelSurfaceNativeSessionAdapter {
  readonly sessionIdentity: object;
  readonly capability: PixelSurfaceNativeCapability;
  readonly maxResidentBytes: number;
  readonly admit: (surface: object, request: PixelSurfaceNativeRequest) => unknown;
  readonly replace: (
    surface: object,
    current: object,
    request: PixelSurfaceNativeRequest,
  ) => unknown;
  readonly cleanup: (surface: object, current: object) => unknown;
  readonly abort: (surface: object, current: object) => void;
}

export interface PixelSurfaceNativeCapability {
  readonly profile: "kitty";
  readonly state: "supported";
  readonly sessionGeneration: string;
}

export interface PixelSurfaceNativeSessionBinding {
  readonly adapter: PixelSurfaceNativeSessionAdapter;
  readonly sessionIdentity: object;
  readonly capability: PixelSurfaceNativeCapability;
  readonly maxResidentBytes: number;
  readonly residentBytes: () => number;
}

export interface PixelSurfaceNativeReceiptRecord {
  readonly receipt: object;
  readonly surface: object;
  readonly binding: PixelSurfaceNativeSessionBinding;
  readonly output: unknown;
  readonly bytes: number;
}

interface PixelSurfaceCleanupRecord {
  readonly surface: object;
  readonly binding: PixelSurfaceNativeSessionBinding;
  readonly receipt: object;
  readonly bytes: number;
  readonly nativeReceipt: object;
}

const RESIDENT_BYTES = new WeakMap<object, { value: number }>();

export function registerPixelSurface(surface: object): void {
  NATIVE_SURFACES.add(surface);
}

export function registerPixelSurfaceNativeSession(
  adapter: PixelSurfaceNativeSessionAdapter,
): PixelSurfaceNativeSessionBinding {
  if (!isPlainRecord(adapter)) {
    throw new TypeError("pixel surface native session authority was malformed");
  }
  const sessionIdentity = ownValue(adapter, "sessionIdentity");
  const capability = exactCapability(ownValue(adapter, "capability"));
  const maxResidentBytes = ownValue(adapter, "maxResidentBytes");
  const admit = ownValue(adapter, "admit");
  const replace = ownValue(adapter, "replace");
  const cleanup = ownValue(adapter, "cleanup");
  const abort = ownValue(adapter, "abort");
  if (!isObjectLike(sessionIdentity) || !Object.isFrozen(sessionIdentity)) {
    throw new TypeError("pixel surface native session identity was malformed");
  }
  if (
    typeof maxResidentBytes !== "number" ||
    !Number.isSafeInteger(maxResidentBytes) ||
    maxResidentBytes < 1 ||
    maxResidentBytes > MAX_PIXEL_SURFACE_BYTES
  ) {
    throw new RangeError("pixel surface aggregate resident-byte limit was unsupported");
  }
  if (
    typeof admit !== "function" ||
    typeof replace !== "function" ||
    typeof cleanup !== "function" ||
    typeof abort !== "function"
  ) {
    throw new TypeError("pixel surface native session adapter was malformed");
  }
  if (NATIVE_SESSION_BINDINGS.has(sessionIdentity)) {
    throw new TypeError("pixel surface native session authority was already registered");
  }
  const bytes = { value: 0 };
  RESIDENT_BYTES.set(sessionIdentity, bytes);
  const binding = FREEZE({
    adapter: FREEZE(adapter),
    capability,
    maxResidentBytes,
    residentBytes: (): number => bytes.value,
    sessionIdentity,
  });
  NATIVE_SESSION_BINDINGS.set(sessionIdentity, binding);
  return binding;
}

export function bindPixelSurfaceNativeSession(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
): void {
  if (!NATIVE_SURFACES.has(surface)) {
    throw new TypeError("pixel surface was not created by the core authority");
  }
  if (NATIVE_SESSION_BINDINGS.get(binding.sessionIdentity) !== binding) {
    throw new TypeError("pixel surface native session authority was not issued");
  }
  if (NATIVE_SURFACE_BINDINGS.has(surface)) {
    throw new TypeError("pixel surface native session authority was already bound");
  }
  NATIVE_SURFACE_BINDINGS.set(surface, binding);
}

export function pixelSurfaceNativeBinding(
  surface: object,
): PixelSurfaceNativeSessionBinding | undefined {
  return NATIVE_SURFACE_BINDINGS.get(surface);
}

export function issuePixelSurfaceNativeReceipt(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
  output: unknown,
  bytes: number,
  nativeReceipt: object,
): object {
  if (NATIVE_SURFACE_BINDINGS.get(surface) !== binding) {
    throw new TypeError("pixel surface receipt authority did not match its surface");
  }
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > binding.maxResidentBytes) {
    throw new RangeError("pixel surface receipt allocation exceeded its host bound");
  }
  const receipt = nativeReceipt;
  if (
    !isObjectLike(receipt) ||
    USED_RECEIPTS.has(receipt) ||
    PENDING_RECEIPTS.has(receipt) ||
    ACTIVE_RECEIPT_IDS.has(receipt)
  ) {
    throw new TypeError("pixel surface native receipt was malformed or already used");
  }
  PENDING_RECEIPTS.set(receipt, { binding, bytes, output, receipt, surface });
  return receipt;
}

export function takePixelSurfaceNativeReceipt(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
  receipt: unknown,
): PixelSurfaceNativeReceiptRecord {
  if (!isObjectLike(receipt) || USED_RECEIPTS.has(receipt)) {
    throw new TypeError("pixel surface native receipt was malformed or already consumed");
  }
  const record = PENDING_RECEIPTS.get(receipt);
  if (record === undefined || record.surface !== surface || record.binding !== binding) {
    throw new TypeError("pixel surface native receipt belonged to another surface or session");
  }
  return record;
}

export function commitPixelSurfaceNativeReceipt(
  receipt: object,
  record: PixelSurfaceNativeReceiptRecord,
): void {
  if (PENDING_RECEIPTS.get(receipt) !== record || USED_RECEIPTS.has(receipt)) {
    throw new TypeError("pixel surface native receipt was not pending");
  }
  const resident = RESIDENT_BYTES.get(record.binding.sessionIdentity);
  if (resident === undefined) throw new TypeError("pixel surface session residency was missing");
  const next = resident.value + record.bytes;
  if (!Number.isSafeInteger(next) || next > record.binding.maxResidentBytes) {
    throw new RangeError("pixel surface aggregate resident bytes exceeded host limit");
  }
  resident.value = next;
  PENDING_RECEIPTS.delete(receipt);
  ACTIVE_RECEIPT_IDS.add(receipt);
  ACTIVE_RECEIPTS.set(record.surface, { ...record, output: null });
}

export function takeActivePixelSurfaceReceipt(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
  receipt: object,
): PixelSurfaceNativeReceiptRecord {
  const record = ACTIVE_RECEIPTS.get(surface);
  if (record === undefined || record.binding !== binding || receipt !== record.receipt) {
    throw new TypeError("pixel surface active receipt was stale or malformed");
  }
  return record;
}

export function activePixelSurfaceReceipt(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
): PixelSurfaceNativeReceiptRecord | undefined {
  const record = ACTIVE_RECEIPTS.get(surface);
  return record?.binding === binding ? record : undefined;
}

export function commitPixelSurfaceReplacement(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
  oldReceipt: object,
  nextReceipt: object,
  nextRecord: PixelSurfaceNativeReceiptRecord,
): void {
  const current = ACTIVE_RECEIPTS.get(surface);
  if (current === undefined || current.binding !== binding || current.receipt !== oldReceipt) {
    throw new TypeError("pixel surface replacement owner was stale");
  }
  if (nextReceipt === oldReceipt || ACTIVE_RECEIPT_IDS.has(nextReceipt)) {
    throw new TypeError("pixel surface replacement receipt was already active");
  }
  const resident = RESIDENT_BYTES.get(binding.sessionIdentity);
  if (resident === undefined) throw new TypeError("pixel surface session residency was missing");
  const nextBytes = resident.value - current.bytes + nextRecord.bytes;
  if (!Number.isSafeInteger(nextBytes) || nextBytes < 0 || nextBytes > binding.maxResidentBytes) {
    throw new RangeError("pixel surface replacement exceeded host resident-byte limit");
  }
  if (PENDING_RECEIPTS.get(nextReceipt) !== nextRecord) {
    throw new TypeError("pixel surface replacement receipt was not pending");
  }
  resident.value = nextBytes;
  PENDING_RECEIPTS.delete(nextReceipt);
  ACTIVE_RECEIPT_IDS.add(nextReceipt);
  ACTIVE_RECEIPTS.set(surface, { ...nextRecord, output: null });
  USED_RECEIPTS.add(oldReceipt);
}

export function discardPixelSurfaceNativeReceipt(
  receipt: object,
  record: PixelSurfaceNativeReceiptRecord,
): void {
  if (PENDING_RECEIPTS.get(receipt) !== record) return;
  PENDING_RECEIPTS.delete(receipt);
  USED_RECEIPTS.add(receipt);
}

export function issuePixelSurfaceCleanupReceipt(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
  receipt: object,
  nativeReceipt: object,
): object {
  const active = ACTIVE_RECEIPTS.get(surface);
  if (active === undefined || active.binding !== binding || active.receipt !== receipt) {
    throw new TypeError("pixel surface cleanup owner was stale");
  }
  const cleanup = nativeReceipt;
  if (!isObjectLike(cleanup) || USED_CLEANUPS.has(cleanup) || PENDING_CLEANUPS.has(cleanup)) {
    throw new TypeError("pixel surface cleanup receipt was malformed or already used");
  }
  PENDING_CLEANUPS.set(cleanup, {
    binding,
    bytes: active.bytes,
    receipt,
    surface,
    nativeReceipt: cleanup,
  });
  return cleanup;
}

export function commitPixelSurfaceCleanup(
  cleanup: object,
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
): void {
  if (USED_CLEANUPS.has(cleanup)) throw new TypeError("pixel surface cleanup receipt was reused");
  const record = PENDING_CLEANUPS.get(cleanup);
  const active = ACTIVE_RECEIPTS.get(surface);
  if (
    record === undefined ||
    record.surface !== surface ||
    record.binding !== binding ||
    active === undefined ||
    active.receipt !== record.receipt
  ) {
    throw new TypeError("pixel surface cleanup receipt was malformed or stale");
  }
  const resident = RESIDENT_BYTES.get(binding.sessionIdentity);
  if (resident === undefined || resident.value < record.bytes) {
    throw new TypeError("pixel surface session residency accounting was stale");
  }
  resident.value -= record.bytes;
  ACTIVE_RECEIPTS.delete(surface);
  PENDING_CLEANUPS.delete(cleanup);
  USED_CLEANUPS.add(cleanup);
  USED_RECEIPTS.add(record.receipt);
}

export function hasActivePixelSurfaceReceipt(surface: object): boolean {
  return ACTIVE_RECEIPTS.has(surface);
}

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    const prototype = Reflect.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function exactCapability(value: unknown): PixelSurfaceNativeCapability {
  if (!isPlainRecord(value)) {
    throw new TypeError("pixel surface native capability evidence was malformed");
  }
  const profile = ownValue(value, "profile");
  const state = ownValue(value, "state");
  const sessionGeneration = ownValue(value, "sessionGeneration");
  if (
    profile !== "kitty" ||
    state !== "supported" ||
    typeof sessionGeneration !== "string" ||
    !isPositiveGeneration(sessionGeneration) ||
    !hasExactCapabilityKeys(value)
  ) {
    throw new TypeError("pixel surface native capability evidence was not exact Kitty support");
  }
  return FREEZE({ profile, sessionGeneration, state });
}

function hasExactCapabilityKeys(value: Readonly<Record<string, unknown>>): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === 3 &&
    keys.every(
      (key) =>
        typeof key === "string" &&
        (key === "profile" || key === "state" || key === "sessionGeneration"),
    )
  );
}

function ownValue(value: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new TypeError(`pixel surface capability field ${key} was missing or accessor-backed`);
  }
  return descriptor.value;
}

function isPositiveGeneration(value: string): boolean {
  return /^[1-9][0-9]{0,19}$/u.test(value);
}
