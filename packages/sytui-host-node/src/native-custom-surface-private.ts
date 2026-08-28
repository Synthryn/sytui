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

/** A session-local operation used to consume a native receipt exactly once. */
export interface NativeCustomSurfaceReceiptOperation {
  readonly kind: "native-custom-surface-receipt";
  readonly receipt: unknown;
  readonly request: NativeCustomSurfaceRenderRequest;
}

export type NativeCustomSurfaceRequest =
  | NativeCustomSurfaceRenderRequest
  | NativeCustomSurfaceReceiptOperation;

const NATIVE_CUSTOM_SURFACE_REQUEST_TOKENS = new WeakMap<object, object>();

/** Bind a core-owned admission token to one semantic request identity. */
export function bindNativeCustomSurfaceRequestToken(
  request: NativeCustomSurfaceRenderRequest,
  token: object,
): void {
  NATIVE_CUSTOM_SURFACE_REQUEST_TOKENS.set(request, token);
}

/** Read the core admission token before a request is detached for native code. */
export function nativeCustomSurfaceRequestToken(
  request: NativeCustomSurfaceRenderRequest,
): object | undefined {
  return NATIVE_CUSTOM_SURFACE_REQUEST_TOKENS.get(request);
}
