import type { NativeCustomSurfaceReceipt, NativeCustomSurfaceRenderRequest } from "./native.ts";

interface NativeCustomSurfaceReceiptRecord {
  readonly output: unknown;
  readonly requestFingerprint: string;
  readonly sessionIdentity: object;
}

interface NativeCustomSurfaceRequestCorrelation {
  readonly alt: string;
  readonly protocol: string;
}

const RECEIPTS = new WeakMap<object, NativeCustomSurfaceReceiptRecord>();
const REQUEST_CORRELATIONS = new WeakMap<object, NativeCustomSurfaceRequestCorrelation>();
const SESSION_IDENTITIES = new WeakMap<object, object>();

export function bindNativeCustomSurfaceRequest(
  request: NativeCustomSurfaceRenderRequest,
  correlation: NativeCustomSurfaceRequestCorrelation,
): NativeCustomSurfaceRenderRequest {
  REQUEST_CORRELATIONS.set(request, Object.freeze({ ...correlation }));
  return request;
}

export function nativeSessionIdentity(session: object): object {
  const existing = SESSION_IDENTITIES.get(session);
  if (existing !== undefined) return existing;
  const identity = Object.freeze({});
  SESSION_IDENTITIES.set(session, identity);
  return identity;
}

export function bindNativeSessionIdentity(session: object, identity: object): void {
  SESSION_IDENTITIES.set(session, identity);
}

export function issueNativeCustomSurfaceReceipt(
  output: unknown,
  requestFingerprint: string,
  sessionIdentity: object,
): NativeCustomSurfaceReceipt {
  const receipt = Object.freeze({ kind: "native-custom-surface-receipt" as const });
  RECEIPTS.set(receipt, {
    output,
    requestFingerprint,
    sessionIdentity,
  });
  return receipt;
}

export function takeNativeCustomSurfaceReceipt(
  receipt: unknown,
  request: NativeCustomSurfaceRenderRequest,
  session: object,
  invalid: (message: string) => Error,
): unknown {
  if (
    receipt === null ||
    typeof receipt !== "object" ||
    Array.isArray(receipt) ||
    !isReceiptObject(receipt) ||
    receipt.kind !== "native-custom-surface-receipt"
  ) {
    throw invalid("the custom surface receipt has an invalid shape");
  }
  const record = RECEIPTS.get(receipt);
  if (record === undefined) {
    throw invalid("the custom surface receipt was not issued by the loaded native session");
  }
  if (record.sessionIdentity !== nativeSessionIdentity(session)) {
    throw invalid("the custom surface receipt belongs to a different native session");
  }
  if (record.requestFingerprint !== nativeCustomSurfaceRequestFingerprint(request)) {
    throw invalid("the custom surface receipt belongs to a different render descriptor");
  }
  RECEIPTS.delete(receipt);
  return record.output;
}

function isReceiptObject(value: object): value is { readonly kind?: unknown } {
  const descriptor = Object.getOwnPropertyDescriptor(value, "kind");
  return descriptor !== undefined && "value" in descriptor;
}

export function nativeCustomSurfaceRequestFingerprint(
  request: NativeCustomSurfaceRenderRequest,
): string {
  const correlation = REQUEST_CORRELATIONS.get(request);
  return JSON.stringify({
    cells: request.cells.map((cell) => ({
      column: cell.column,
      hit_owner: cell.hit_owner,
      row: cell.row,
      semantic_owner: cell.semantic_owner,
      style: cell.style,
      text: cell.text,
    })),
    clip: request.clip,
    columns: request.columns,
    limits: request.limits,
    origin: request.origin,
    profile: request.profile,
    rows: request.rows,
    runs: request.runs.map((run) => ({
      column: run.column,
      hit_owner: run.hit_owner,
      row: run.row,
      semantic_owner: run.semantic_owner,
      style: run.style,
      text: run.text,
      wrap: run.wrap,
    })),
    ...(correlation === undefined ? {} : { correlation }),
  });
}
