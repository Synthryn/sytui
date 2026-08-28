import type { NativeCustomSurfaceRenderRequest } from "./native.ts";

interface NativeCustomSurfaceRequestCorrelation {
  readonly alt: string;
  readonly protocol: string;
}

const REQUEST_CORRELATIONS = new WeakMap<object, NativeCustomSurfaceRequestCorrelation>();

export function bindNativeCustomSurfaceRequest(
  request: NativeCustomSurfaceRenderRequest,
  correlation: NativeCustomSurfaceRequestCorrelation,
): NativeCustomSurfaceRenderRequest {
  REQUEST_CORRELATIONS.set(request, Object.freeze({ ...correlation }));
  return request;
}

export function nativeCustomSurfaceRequestFingerprint(
  request: NativeCustomSurfaceRenderRequest,
): string {
  const correlation = REQUEST_CORRELATIONS.get(request);
  return JSON.stringify({
    cells: request.cells.map((cell) => ({
      column: cell.column,
      hitOwner: cell.hitOwner,
      row: cell.row,
      semanticOwner: cell.semanticOwner,
      style: cell.style,
      text: cell.text,
      textUtf16: cell.textUtf16 === undefined ? undefined : [...cell.textUtf16],
    })),
    clip: request.clip,
    columns: request.columns,
    limits: request.limits,
    origin: request.origin,
    profile: request.profile,
    rows: request.rows,
    runs: request.runs.map((run) => ({
      column: run.column,
      hitOwner: run.hitOwner,
      row: run.row,
      semanticOwner: run.semanticOwner,
      style: run.style,
      text: run.text,
      textUtf16: run.textUtf16 === undefined ? undefined : [...run.textUtf16],
      wrap: run.wrap,
    })),
    ...(correlation === undefined ? {} : { correlation }),
  });
}
