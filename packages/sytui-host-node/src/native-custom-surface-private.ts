export interface NativeCustomSurfacePoint {
  readonly column: number;
  readonly row: number;
}

export interface NativeCustomSurfaceRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeCustomSurfaceStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly attributes: readonly string[];
}

export interface NativeCustomSurfaceCell {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  /** Raw UTF-16 code units used to preserve lone surrogates across N-API. */
  readonly textUtf16: readonly number[];
  readonly style?: NativeCustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export interface NativeCustomSurfaceRun {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  /** Raw UTF-16 code units used to preserve lone surrogates across N-API. */
  readonly textUtf16: readonly number[];
  readonly wrap: boolean;
  readonly style?: NativeCustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export interface NativeCustomSurfaceLimits {
  readonly maxCells: number;
  readonly maxOutputSpans: number;
  readonly maxRuns: number;
  readonly maxTextBytes: number;
  readonly maxTextUnits: number;
}

export interface NativeCustomSurfaceRenderRequest {
  readonly alt: string;
  readonly columns: number;
  readonly rows: number;
  readonly protocol: string;
  readonly clip: NativeCustomSurfaceRect;
  readonly origin: NativeCustomSurfacePoint;
  readonly profile: string;
  readonly cells: readonly NativeCustomSurfaceCell[];
  readonly runs: readonly NativeCustomSurfaceRun[];
  readonly limits: NativeCustomSurfaceLimits;
}

/** Opaque session-local operation used to consume a native receipt exactly once. */
export type NativeCustomSurfaceReceiptOperation = object;

export type NativeCustomSurfaceRequest =
  | NativeCustomSurfaceRenderRequest
  | NativeCustomSurfaceReceiptOperation;

export interface NativeCustomSurfaceSessionAdapter {
  readonly sessionIdentity: object;
  readonly render: (request: NativeCustomSurfaceRequest) => unknown;
}

const SAFE_OBJECT_FREEZE = Object.freeze;
const SAFE_WEAK_MAP = WeakMap;
const NATIVE_CUSTOM_SURFACE_REQUEST_DESCRIPTORS = new SAFE_WEAK_MAP<object, object>();
const NATIVE_CUSTOM_SURFACE_SESSION_ADAPTERS = new SAFE_WEAK_MAP<
  object,
  NativeCustomSurfaceSessionAdapter
>();
const NATIVE_CUSTOM_SURFACE_RECEIPT_OPERATIONS = new SAFE_WEAK_MAP<
  object,
  Readonly<{ readonly receipt: unknown; readonly request: NativeCustomSurfaceRenderRequest }>
>();

/** Bind a semantic request to the exact core descriptor that created it. */
export function bindNativeCustomSurfaceRequestDescriptor(
  request: NativeCustomSurfaceRenderRequest,
  descriptor: object,
): void {
  NATIVE_CUSTOM_SURFACE_REQUEST_DESCRIPTORS.set(request, descriptor);
}

/** Read the descriptor only through the private request identity map. */
export function nativeCustomSurfaceRequestDescriptor(request: unknown): object | undefined {
  if (!isObjectLike(request)) return undefined;
  return NATIVE_CUSTOM_SURFACE_REQUEST_DESCRIPTORS.get(request);
}

/** Return true only for semantic requests issued by this host adapter. */
export function isNativeCustomSurfaceRenderRequest(
  value: NativeCustomSurfaceRequest,
): value is NativeCustomSurfaceRenderRequest {
  return nativeCustomSurfaceRequestDescriptor(value) !== undefined;
}

/** Bind a loaded native session adapter without adding a method to its handle. */
export function bindNativeCustomSurfaceSession(
  session: object,
  adapter: NativeCustomSurfaceSessionAdapter,
): void {
  NATIVE_CUSTOM_SURFACE_SESSION_ADAPTERS.set(session, adapter);
}

/** Read a loaded native session adapter by exact handle identity. */
export function nativeCustomSurfaceSession(
  session: unknown,
): NativeCustomSurfaceSessionAdapter | undefined {
  if (!isObjectLike(session)) return undefined;
  return NATIVE_CUSTOM_SURFACE_SESSION_ADAPTERS.get(session);
}

/** Create an operation that can only be recognized through this module's map. */
export function createNativeCustomSurfaceReceiptOperation(
  receipt: unknown,
  request: NativeCustomSurfaceRenderRequest,
): NativeCustomSurfaceReceiptOperation {
  const operation = SAFE_OBJECT_FREEZE({});
  NATIVE_CUSTOM_SURFACE_RECEIPT_OPERATIONS.set(operation, { receipt, request });
  return operation;
}

/** Resolve an internal receipt operation without trusting public fields. */
export function nativeCustomSurfaceReceiptOperation(
  value: unknown,
):
  | Readonly<{ readonly receipt: unknown; readonly request: NativeCustomSurfaceRenderRequest }>
  | undefined {
  if (!isObjectLike(value)) return undefined;
  return NATIVE_CUSTOM_SURFACE_RECEIPT_OPERATIONS.get(value);
}

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}
