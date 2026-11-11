import {
  bindNativeCustomSurfaceRequestDescriptor,
  nativeCustomSurfaceRequestDescriptor,
  type NativeCustomSurfaceCell,
  type NativeCustomSurfaceRenderRequest,
  type NativeCustomSurfaceRun,
  type NativeCustomSurfaceStyle,
} from "./native-custom-surface-private.ts";

/** Freeze a semantic request before it crosses into a loaded native binding. */
export function freezeNativeCustomSurfaceRequest(
  request: NativeCustomSurfaceRenderRequest,
): NativeCustomSurfaceRenderRequest {
  const frozen = Object.freeze({
    alt: request.alt,
    cells: Object.freeze(request.cells.map(freezeNativeCustomSurfaceCell)),
    clip: Object.freeze({
      column: request.clip.column,
      height: request.clip.height,
      row: request.clip.row,
      width: request.clip.width,
    }),
    columns: request.columns,
    limits: Object.freeze({
      maxCells: request.limits.maxCells,
      maxOutputSpans: request.limits.maxOutputSpans,
      maxRuns: request.limits.maxRuns,
      maxTextBytes: request.limits.maxTextBytes,
      maxTextUnits: request.limits.maxTextUnits,
    }),
    origin: Object.freeze({ column: request.origin.column, row: request.origin.row }),
    profile: request.profile,
    protocol: request.protocol,
    rows: request.rows,
    runs: Object.freeze(request.runs.map(freezeNativeCustomSurfaceRun)),
  });
  const descriptor = nativeCustomSurfaceRequestDescriptor(request);
  if (descriptor !== undefined) bindNativeCustomSurfaceRequestDescriptor(frozen, descriptor);
  return frozen;
}

/** Canonical request identity used to bind a receipt to one descriptor. */
export function nativeCustomSurfaceRequestFingerprint(
  request: NativeCustomSurfaceRenderRequest,
): string {
  return JSON.stringify({
    alt: request.alt,
    cells: request.cells.map((cell) => ({
      column: cell.column,
      hitOwner: cell.hitOwner,
      row: cell.row,
      semanticOwner: cell.semanticOwner,
      style: cell.style,
      text: cell.text,
      textUtf16: [...cell.textUtf16],
    })),
    clip: request.clip,
    columns: request.columns,
    limits: request.limits,
    origin: request.origin,
    profile: request.profile,
    protocol: request.protocol,
    rows: request.rows,
    runs: request.runs.map((run) => ({
      column: run.column,
      hitOwner: run.hitOwner,
      row: run.row,
      semanticOwner: run.semanticOwner,
      style: run.style,
      text: run.text,
      textUtf16: [...run.textUtf16],
      wrap: run.wrap,
    })),
  });
}

function freezeNativeCustomSurfaceCell(cell: NativeCustomSurfaceCell): NativeCustomSurfaceCell {
  return Object.freeze({
    column: cell.column,
    ...(cell.hitOwner === undefined || cell.hitOwner === null ? {} : { hitOwner: cell.hitOwner }),
    row: cell.row,
    ...(cell.semanticOwner === undefined ? {} : { semanticOwner: cell.semanticOwner }),
    ...(cell.style === undefined ? {} : { style: freezeNativeCustomSurfaceStyle(cell.style) }),
    text: cell.text,
    textUtf16: Object.freeze([...cell.textUtf16]),
  });
}

function freezeNativeCustomSurfaceRun(run: NativeCustomSurfaceRun): NativeCustomSurfaceRun {
  return Object.freeze({
    column: run.column,
    ...(run.hitOwner === undefined || run.hitOwner === null ? {} : { hitOwner: run.hitOwner }),
    row: run.row,
    ...(run.semanticOwner === undefined ? {} : { semanticOwner: run.semanticOwner }),
    ...(run.style === undefined ? {} : { style: freezeNativeCustomSurfaceStyle(run.style) }),
    text: run.text,
    textUtf16: Object.freeze([...run.textUtf16]),
    wrap: run.wrap,
  });
}

function freezeNativeCustomSurfaceStyle(style: NativeCustomSurfaceStyle): NativeCustomSurfaceStyle {
  return Object.freeze({
    ...(style.background === undefined ? {} : { background: style.background }),
    ...(style.foreground === undefined ? {} : { foreground: style.foreground }),
    attributes: Object.freeze([...style.attributes]),
  });
}
