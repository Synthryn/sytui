import type {
  CustomSurfaceLimits,
  CustomSurfaceRenderContext,
  CustomSurfaceSemanticContent,
} from "./custom-surface.ts";
import { invalid } from "./custom-surface-errors.ts";

export interface CustomSurfaceDescriptorData {
  readonly alt: string;
  readonly content: CustomSurfaceSemanticContent;
  readonly context: CustomSurfaceRenderContext;
  readonly limits: Readonly<Required<CustomSurfaceLimits>>;
  readonly protocol: string;
}

/** Opaque identity used only by the loaded native session adapter. */
export type CustomSurfaceNativeSessionCapability = object;

export interface CustomSurfaceNativeReceiptRecord {
  readonly descriptor: object;
  readonly session: CustomSurfaceNativeSessionCapability;
  readonly capability: (token: object) => boolean;
  readonly token: object;
}

const CUSTOM_SURFACE_DESCRIPTORS = new WeakMap<object, CustomSurfaceDescriptorData>();
const NATIVE_SESSION_CAPABILITIES = new WeakSet<object>();
const NATIVE_SURFACE_RECEIPTS = new WeakMap<object, CustomSurfaceNativeReceiptRecord>();
const ISSUED_NATIVE_CAPABILITIES = new WeakSet<object>();

/** Retain normalized descriptor data without attaching authority to the descriptor. */
export function registerCustomSurfaceDescriptor(
  descriptor: object,
  data: CustomSurfaceDescriptorData,
): void {
  if (CUSTOM_SURFACE_DESCRIPTORS.has(descriptor)) {
    invalid("an unregistered custom surface render descriptor", "already registered");
  }
  CUSTOM_SURFACE_DESCRIPTORS.set(descriptor, Object.freeze(data));
}

/** Read normalized descriptor data for the private native adapter. */
export function customSurfaceDescriptorData(
  value: unknown,
): CustomSurfaceDescriptorData | undefined {
  if (!isObjectLike(value)) return undefined;
  return CUSTOM_SURFACE_DESCRIPTORS.get(value);
}

/** Register one loaded native-session identity without exposing it publicly. */
export function registerCustomSurfaceNativeSession(
  capability: CustomSurfaceNativeSessionCapability,
): void {
  if (!isObjectLike(capability)) {
    invalid("an unforgeable native custom surface session capability", "missing");
  }
  NATIVE_SESSION_CAPABILITIES.add(capability);
}

export function isRegisteredCustomSurfaceNativeSession(
  value: CustomSurfaceNativeSessionCapability,
): boolean {
  return NATIVE_SESSION_CAPABILITIES.has(value);
}

export function isIssuedCustomSurfaceNativeCapability(value: unknown): value is object {
  return isObjectLike(value) && ISSUED_NATIVE_CAPABILITIES.has(value);
}

/** Bind one native-issued receipt to its exact descriptor and session. */
export function registerCustomSurfaceNativeReceipt(
  descriptor: unknown,
  receipt: unknown,
  session: CustomSurfaceNativeSessionCapability,
): void {
  if (!isObjectLike(descriptor) || CUSTOM_SURFACE_DESCRIPTORS.get(descriptor) === undefined) {
    invalid("a registered custom surface render descriptor", "missing or forged");
  }
  if (!isObjectLike(receipt)) {
    invalid("a native custom surface receipt", "missing or malformed");
  }
  if (!NATIVE_SESSION_CAPABILITIES.has(session)) {
    invalid("a registered native custom surface session capability", "missing or forged");
  }
  if (NATIVE_SURFACE_RECEIPTS.has(receipt)) {
    invalid("a single-use native custom surface receipt", "already registered");
  }
  const token = Object.freeze({});
  const capability = Object.freeze((candidate: object): boolean => candidate === token);
  ISSUED_NATIVE_CAPABILITIES.add(capability);
  NATIVE_SURFACE_RECEIPTS.set(receipt, {
    capability,
    descriptor,
    session,
    token,
  });
}

export function customSurfaceNativeReceiptData(
  value: unknown,
): CustomSurfaceNativeReceiptRecord | undefined {
  if (!isObjectLike(value)) return undefined;
  return NATIVE_SURFACE_RECEIPTS.get(value);
}

export function consumeCustomSurfaceNativeReceipt(
  value: unknown,
): CustomSurfaceNativeReceiptRecord | undefined {
  const record = customSurfaceNativeReceiptData(value);
  if (record !== undefined && isObjectLike(value)) NATIVE_SURFACE_RECEIPTS.delete(value);
  return record;
}

export function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}
