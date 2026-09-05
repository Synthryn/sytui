import {
  MAX_PIXEL_SURFACE_BYTES,
  MAX_PIXEL_SURFACE_DIMENSION,
  type PixelSurfaceCapabilityWitness,
  type PixelSurfaceNativeRequest,
} from "./pixel-surface-types.ts";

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
const RESERVATIONS = new WeakMap<object, PixelSurfaceNativeReservationRecord>();

export interface PixelSurfaceNativeSessionAdapter {
  readonly sessionIdentity: object;
  readonly capability: PixelSurfaceNativeCapability;
  readonly maxResidentBytes: number;
  /** Return the live capability witness for this loaded native session. */
  readonly currentCapability: () => PixelSurfaceNativeCapability;
  /** Return whether the loaded native session has been disposed. */
  readonly isDisposed: () => boolean;
  readonly admit: (
    surface: object,
    request: PixelSurfaceNativeRequest,
    reservation: PixelSurfaceNativeReservation,
  ) => unknown;
  readonly replace: (
    surface: object,
    current: object,
    request: PixelSurfaceNativeRequest,
    reservation: PixelSurfaceNativeReservation,
  ) => unknown;
  /** Confirm the native prepared replacement became the active owner. */
  readonly commitReplace: (current: object, replacement: object) => void;
  readonly cleanup: (surface: object, current: object) => unknown;
  /** Retire the host cleanup record after core ownership commits. */
  readonly finalizeCleanup: (surface: object, current: object, cleanup: object) => void;
  /** Retry native rollback held by the host before another allocation. */
  readonly recover: (surface: object) => void;
  readonly abort: (
    surface: object,
    current: object,
    reservation?: PixelSurfaceNativeReservation,
  ) => void;
}

export type PixelSurfaceNativeCapability = PixelSurfaceCapabilityWitness;

export interface PixelSurfaceNativeSessionBinding {
  readonly adapter: PixelSurfaceNativeSessionAdapter;
  readonly sessionIdentity: object;
  readonly capability: PixelSurfaceNativeCapability;
  readonly maxResidentBytes: number;
  readonly residentBytes: () => number;
}

/** Opaque token reserved before a native allocation is attempted. */
export type PixelSurfaceNativeReservation = object;

type PixelSurfaceNativeReservationKind = "admit" | "replace";
type PixelSurfaceNativeReservationState = "reserved" | "released" | "committed";

interface PixelSurfaceNativeReservationRecord {
  readonly binding: PixelSurfaceNativeSessionBinding;
  readonly bytes: number;
  readonly kind: PixelSurfaceNativeReservationKind;
  readonly oldReceipt?: object;
  readonly surface: object;
  readonly token: object;
  state: PixelSurfaceNativeReservationState;
}

export interface PixelSurfaceNativeReceiptRecord {
  readonly receipt: object;
  readonly surface: object;
  readonly binding: PixelSurfaceNativeSessionBinding;
  output: unknown;
  readonly bytes: number;
  readonly reservation: PixelSurfaceNativeReservation;
}

interface PixelSurfaceCleanupRecord {
  readonly surface: object;
  readonly binding: PixelSurfaceNativeSessionBinding;
  readonly receipt: object;
  readonly bytes: number;
  readonly nativeReceipt: object;
}

interface ResidentBytes {
  committed: number;
  reserved: number;
}

const RESIDENT_BYTES = new WeakMap<object, ResidentBytes>();

export function registerPixelSurface(surface: object): void {
  NATIVE_SURFACES.add(surface);
}

export function registerPixelSurfaceNativeSession(
  adapter: PixelSurfaceNativeSessionAdapter,
): PixelSurfaceNativeSessionBinding {
  if (!isPlainRecord(adapter)) {
    throw new TypeError("pixel surface native session authority was malformed");
  }
  if (
    !hasExactKeys(adapter, [
      "sessionIdentity",
      "capability",
      "maxResidentBytes",
      "currentCapability",
      "isDisposed",
      "admit",
      "replace",
      "commitReplace",
      "cleanup",
      "finalizeCleanup",
      "recover",
      "abort",
    ])
  ) {
    throw new TypeError("pixel surface native session authority had unexpected fields");
  }
  const sessionIdentity = ownValue(adapter, "sessionIdentity");
  const capability = exactCapability(ownValue(adapter, "capability"));
  const maxResidentBytes = ownValue(adapter, "maxResidentBytes");
  const currentCapability = ownValue(adapter, "currentCapability");
  const isDisposed = ownValue(adapter, "isDisposed");
  const admit = ownValue(adapter, "admit");
  const replace = ownValue(adapter, "replace");
  const commitReplace = ownValue(adapter, "commitReplace");
  const cleanup = ownValue(adapter, "cleanup");
  const finalizeCleanup = ownValue(adapter, "finalizeCleanup");
  const recover = ownValue(adapter, "recover");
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
    typeof currentCapability !== "function" ||
    typeof isDisposed !== "function" ||
    typeof admit !== "function" ||
    typeof replace !== "function" ||
    typeof commitReplace !== "function" ||
    typeof cleanup !== "function" ||
    typeof finalizeCleanup !== "function" ||
    typeof recover !== "function" ||
    typeof abort !== "function"
  ) {
    throw new TypeError("pixel surface native session adapter was malformed");
  }
  if (NATIVE_SESSION_BINDINGS.has(sessionIdentity)) {
    throw new TypeError("pixel surface native session authority was already registered");
  }
  const bytes: ResidentBytes = { committed: 0, reserved: 0 };
  RESIDENT_BYTES.set(sessionIdentity, bytes);
  const binding = FREEZE({
    adapter: FREEZE(adapter),
    capability,
    maxResidentBytes,
    residentBytes: (): number => bytes.committed,
    sessionIdentity,
  });
  NATIVE_SESSION_BINDINGS.set(sessionIdentity, binding);
  return binding;
}

/** Reserve aggregate bytes before invoking a native admission operation. */
export function reservePixelSurfaceNativeAdmission(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
  bytes: number,
): PixelSurfaceNativeReservation {
  assertBoundSurface(surface, binding);
  assertLiveBinding(binding);
  const resident = residentState(binding);
  validateReservationBytes(bytes, binding);
  const next = resident.committed + resident.reserved + bytes;
  if (!Number.isSafeInteger(next) || next > binding.maxResidentBytes) {
    throw new RangeError("pixel surface aggregate resident bytes exceeded host limit");
  }
  const token = FREEZE({});
  RESERVATIONS.set(token, {
    binding,
    bytes,
    kind: "admit",
    state: "reserved",
    surface,
    token,
  });
  resident.reserved += bytes;
  return token;
}

/** Validate the live capability without exposing its mutable source object. */
export function currentPixelSurfaceNativeCapability(
  binding: PixelSurfaceNativeSessionBinding,
): PixelSurfaceNativeCapability {
  const current = exactCapability(binding.adapter.currentCapability());
  if (!sameCapability(current, binding.capability)) {
    throw new TypeError("pixel surface capability or admission generation was stale");
  }
  return current;
}

/**
 * Reserve candidate bytes while the current raster remains resident. The
 * peak deliberately counts both resources, so replacement cannot transiently
 * exceed the native session bound.
 */
export function reservePixelSurfaceNativeReplacement(
  surface: object,
  binding: PixelSurfaceNativeSessionBinding,
  oldReceipt: object,
  bytes: number,
): PixelSurfaceNativeReservation {
  assertBoundSurface(surface, binding);
  assertLiveBinding(binding);
  const current = ACTIVE_RECEIPTS.get(surface);
  if (current === undefined || current.binding !== binding || current.receipt !== oldReceipt) {
    throw new TypeError("pixel surface replacement owner was stale");
  }
  const resident = residentState(binding);
  validateReservationBytes(bytes, binding);
  const peak = resident.committed + resident.reserved + bytes;
  if (!Number.isSafeInteger(peak) || peak > binding.maxResidentBytes) {
    throw new RangeError("pixel surface replacement peak exceeded host resident-byte limit");
  }
  const token = FREEZE({});
  RESERVATIONS.set(token, {
    binding,
    bytes,
    kind: "replace",
    oldReceipt,
    state: "reserved",
    surface,
    token,
  });
  resident.reserved += bytes;
  return token;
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
  reservation: PixelSurfaceNativeReservation,
): object {
  assertBoundSurface(surface, binding);
  const reserved = reservationRecord(reservation);
  if (
    reserved.binding !== binding ||
    reserved.surface !== surface ||
    reserved.state !== "reserved" ||
    reserved.bytes !== bytes
  ) {
    throw new TypeError("pixel surface native reservation did not match its receipt");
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
  PENDING_RECEIPTS.set(receipt, {
    binding,
    bytes,
    output,
    receipt,
    reservation,
    surface,
  });
  return receipt;
}

/** Return true only for a native receipt not known to any core transaction. */
export function isPixelSurfaceNativeReceiptFresh(value: unknown): value is object {
  return (
    isObjectLike(value) &&
    !USED_RECEIPTS.has(value) &&
    !PENDING_RECEIPTS.has(value) &&
    !ACTIVE_RECEIPT_IDS.has(value)
  );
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
  const reservation = reservationRecord(record.reservation);
  if (
    reservation.binding !== record.binding ||
    reservation.surface !== record.surface ||
    reservation.kind !== "admit" ||
    reservation.state !== "reserved"
  ) {
    throw new TypeError("pixel surface native reservation was not pending");
  }
  const resident = residentState(record.binding);
  resident.reserved -= record.bytes;
  resident.committed += record.bytes;
  reservation.state = "committed";
  RESERVATIONS.delete(record.reservation);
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
  if (PENDING_RECEIPTS.get(nextReceipt) !== nextRecord) {
    throw new TypeError("pixel surface replacement receipt was not pending");
  }
  const reservation = reservationRecord(nextRecord.reservation);
  if (
    reservation.binding !== binding ||
    reservation.surface !== surface ||
    reservation.kind !== "replace" ||
    reservation.oldReceipt !== oldReceipt ||
    reservation.state !== "reserved" ||
    reservation.bytes !== nextRecord.bytes
  ) {
    throw new TypeError("pixel surface replacement reservation was not pending");
  }
  const resident = residentState(binding);
  const nextBytes = resident.committed - current.bytes + nextRecord.bytes;
  if (!Number.isSafeInteger(nextBytes) || nextBytes < 0 || nextBytes > binding.maxResidentBytes) {
    throw new RangeError("pixel surface replacement exceeded host resident-byte limit");
  }
  resident.reserved -= nextRecord.bytes;
  resident.committed = nextBytes;
  reservation.state = "committed";
  RESERVATIONS.delete(nextRecord.reservation);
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
  releasePixelSurfaceNativeReservation(record.reservation);
  USED_RECEIPTS.add(receipt);
}

/** Drop native output bytes while retaining only the receipt for rollback. */
export function releasePixelSurfaceNativeReceiptOutput(
  receipt: object,
  record: PixelSurfaceNativeReceiptRecord,
): void {
  if (PENDING_RECEIPTS.get(receipt) === record) record.output = null;
}

/** Release a pending reservation only after native rollback has succeeded. */
export function releasePixelSurfaceNativeReservation(
  reservation: PixelSurfaceNativeReservation,
): void {
  if (!isObjectLike(reservation)) {
    throw new TypeError("pixel surface native reservation was malformed");
  }
  const record = RESERVATIONS.get(reservation);
  if (record === undefined) return;
  if (record.state !== "reserved") return;
  const resident = residentState(record.binding);
  if (resident.reserved < record.bytes) {
    throw new TypeError("pixel surface pending residency accounting was stale");
  }
  resident.reserved -= record.bytes;
  record.state = "released";
  RESERVATIONS.delete(reservation);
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
  const resident = residentState(binding);
  if (resident.committed < record.bytes) {
    throw new TypeError("pixel surface session residency accounting was stale");
  }
  resident.committed -= record.bytes;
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

function assertBoundSurface(surface: object, binding: PixelSurfaceNativeSessionBinding): void {
  if (NATIVE_SURFACE_BINDINGS.get(surface) !== binding) {
    throw new TypeError("pixel surface native authority did not match its surface");
  }
  if (NATIVE_SESSION_BINDINGS.get(binding.sessionIdentity) !== binding) {
    throw new TypeError("pixel surface native session authority was not issued");
  }
}

function assertLiveBinding(binding: PixelSurfaceNativeSessionBinding): void {
  if (binding.adapter.isDisposed()) {
    throw new TypeError("pixel surface native session was disposed");
  }
  currentPixelSurfaceNativeCapability(binding);
}

function residentState(binding: PixelSurfaceNativeSessionBinding): ResidentBytes {
  const resident = RESIDENT_BYTES.get(binding.sessionIdentity);
  if (resident === undefined) throw new TypeError("pixel surface session residency was missing");
  return resident;
}

function reservationRecord(
  reservation: PixelSurfaceNativeReservation,
): PixelSurfaceNativeReservationRecord {
  if (!isObjectLike(reservation)) {
    throw new TypeError("pixel surface native reservation was malformed");
  }
  const record = RESERVATIONS.get(reservation);
  if (record === undefined) throw new TypeError("pixel surface native reservation was not issued");
  return record;
}

function validateReservationBytes(bytes: number, binding: PixelSurfaceNativeSessionBinding): void {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > binding.maxResidentBytes) {
    throw new RangeError("pixel surface receipt allocation exceeded its host bound");
  }
}

function sameCapability(
  left: PixelSurfaceNativeCapability,
  right: PixelSurfaceNativeCapability,
): boolean {
  return (
    left.profile === right.profile &&
    left.state === right.state &&
    left.sessionGeneration === right.sessionGeneration &&
    left.routeGeneration === right.routeGeneration &&
    left.resizeGeneration === right.resizeGeneration &&
    left.columns === right.columns &&
    left.rows === right.rows &&
    left.cellWidth === right.cellWidth &&
    left.cellHeight === right.cellHeight &&
    left.windowWidth === right.windowWidth &&
    left.windowHeight === right.windowHeight
  );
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
  const routeGeneration = ownValue(value, "routeGeneration");
  const resizeGeneration = ownValue(value, "resizeGeneration");
  const columns = geometryDimension(value, "columns");
  const rows = geometryDimension(value, "rows");
  const cellWidth = geometryDimension(value, "cellWidth");
  const cellHeight = geometryDimension(value, "cellHeight");
  const windowWidth = geometryDimension(value, "windowWidth");
  const windowHeight = geometryDimension(value, "windowHeight");
  if (
    profile !== "kitty" ||
    state !== "supported" ||
    typeof sessionGeneration !== "string" ||
    !isPositiveGeneration(sessionGeneration) ||
    typeof routeGeneration !== "string" ||
    !isRouteGeneration(routeGeneration) ||
    typeof resizeGeneration !== "string" ||
    !isGeneration(resizeGeneration, true) ||
    columns * cellWidth !== windowWidth ||
    rows * cellHeight !== windowHeight ||
    !hasExactCapabilityKeys(value)
  ) {
    throw new TypeError("pixel surface native capability evidence was not exact Kitty support");
  }
  return FREEZE({
    cellHeight,
    cellWidth,
    columns,
    profile,
    resizeGeneration,
    routeGeneration,
    rows,
    sessionGeneration,
    state,
    windowHeight,
    windowWidth,
  });
}

function hasExactCapabilityKeys(value: Readonly<Record<string, unknown>>): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === 11 &&
    keys.every(
      (key) =>
        typeof key === "string" &&
        [
          "profile",
          "state",
          "sessionGeneration",
          "routeGeneration",
          "resizeGeneration",
          "columns",
          "rows",
          "cellWidth",
          "cellHeight",
          "windowWidth",
          "windowHeight",
        ].includes(key),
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
  return isGeneration(value, false);
}

function isGeneration(value: string, allowZero: boolean): boolean {
  return (allowZero && value === "0") || /^[1-9][0-9]{0,19}$/u.test(value);
}

function isRouteGeneration(value: string): boolean {
  return (
    value.length > 0 &&
    new TextEncoder().encode(value).byteLength <= 64 &&
    !hasControlCharacter(value)
  );
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function geometryDimension(value: Readonly<Record<string, unknown>>, key: string): number {
  const dimension = ownValue(value, key);
  if (
    typeof dimension !== "number" ||
    !Number.isSafeInteger(dimension) ||
    dimension < 1 ||
    dimension > MAX_PIXEL_SURFACE_DIMENSION
  ) {
    throw new TypeError(`pixel surface capability ${key} was invalid`);
  }
  return dimension;
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === "string" && expected.includes(key))
  );
}
