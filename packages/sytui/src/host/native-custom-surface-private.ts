import { isObjectLike } from "../core/custom-surface-authority.ts";
interface NativeCustomSurfacePoint {
  readonly column: number;
  readonly row: number;
}

interface NativeCustomSurfaceRect {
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

interface NativeCustomSurfaceLimits {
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

type NativeCustomSurfaceReceiptOperation = object;

export type NativeCustomSurfaceRequest =
  | NativeCustomSurfaceRenderRequest
  | NativeCustomSurfaceReceiptOperation;

export interface NativeCustomSurfaceSessionAdapter {
  readonly sessionIdentity: object;
  readonly render: (request: NativeCustomSurfaceRequest) => unknown;
}

const NATIVE_CUSTOM_SURFACE_REQUEST_DESCRIPTORS = new WeakMap<object, object>();
const NATIVE_CUSTOM_SURFACE_SESSION_ADAPTERS = new WeakMap<
  object,
  NativeCustomSurfaceSessionAdapter
>();
const NATIVE_CUSTOM_SURFACE_RECEIPT_OPERATIONS = new WeakMap<
  object,
  Readonly<{ readonly receipt: unknown; readonly request: NativeCustomSurfaceRenderRequest }>
>();

export function bindNativeCustomSurfaceRequestDescriptor(
  request: NativeCustomSurfaceRenderRequest,
  descriptor: object,
): void {
  NATIVE_CUSTOM_SURFACE_REQUEST_DESCRIPTORS.set(request, descriptor);
}

export function nativeCustomSurfaceRequestDescriptor(request: unknown): object | undefined {
  if (!isObjectLike(request)) return undefined;
  return NATIVE_CUSTOM_SURFACE_REQUEST_DESCRIPTORS.get(request);
}

export function isNativeCustomSurfaceRenderRequest(
  value: NativeCustomSurfaceRequest,
): value is NativeCustomSurfaceRenderRequest {
  return nativeCustomSurfaceRequestDescriptor(value) !== undefined;
}

export function bindNativeCustomSurfaceSession(
  session: object,
  adapter: NativeCustomSurfaceSessionAdapter,
): void {
  NATIVE_CUSTOM_SURFACE_SESSION_ADAPTERS.set(session, adapter);
}

export function nativeCustomSurfaceSession(
  session: unknown,
): NativeCustomSurfaceSessionAdapter | undefined {
  if (!isObjectLike(session)) return undefined;
  return NATIVE_CUSTOM_SURFACE_SESSION_ADAPTERS.get(session);
}

export function nativeCustomSurfaceReceiptOperation(
  value: unknown,
):
  | Readonly<{ readonly receipt: unknown; readonly request: NativeCustomSurfaceRenderRequest }>
  | undefined {
  if (!isObjectLike(value)) return undefined;
  return NATIVE_CUSTOM_SURFACE_RECEIPT_OPERATIONS.get(value);
}
