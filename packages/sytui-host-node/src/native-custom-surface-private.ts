import { nativeCustomSurfaceRequestFingerprint } from "./native-custom-surface-receipt.ts";
import {
  validateNativeCustomSurfaceOutput,
  validateNativeCustomSurfaceRequest,
} from "./native-custom-surface-validation.ts";

interface NativeCustomSurfaceRecord {
  readonly [key: string]: unknown;
}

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
  readonly textUtf16?: readonly number[];
  readonly style?: NativeCustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export interface NativeCustomSurfaceRun {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  /** Raw UTF-16 code units used to preserve lone surrogates across N-API. */
  readonly textUtf16?: readonly number[];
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
  readonly columns: number;
  readonly rows: number;
  readonly clip: NativeCustomSurfaceRect;
  readonly origin: NativeCustomSurfacePoint;
  readonly profile: string;
  readonly cells: readonly NativeCustomSurfaceCell[];
  readonly runs: readonly NativeCustomSurfaceRun[];
  readonly limits: NativeCustomSurfaceLimits;
}

const nativeCustomSurfaceReceiptBrand: unique symbol = Symbol(
  "sytui.native-custom-surface-receipt",
);

export interface NativeCustomSurfaceReceipt {
  readonly kind: "native-custom-surface-receipt";
  readonly [nativeCustomSurfaceReceiptBrand]: true;
}

interface NativeCustomSurfaceReceiptRecord {
  readonly output: unknown;
  readonly requestFingerprint: string;
  readonly sessionIdentity: object;
}

const NATIVE_CUSTOM_SURFACE_RECEIPTS = new WeakMap<object, NativeCustomSurfaceReceiptRecord>();
const NATIVE_SESSION_IDENTITIES = new WeakMap<object, object>();

export function nativeSessionIdentity(session: object): object {
  const existing = NATIVE_SESSION_IDENTITIES.get(session);
  if (existing !== undefined) return existing;
  const identity = Object.freeze({});
  NATIVE_SESSION_IDENTITIES.set(session, identity);
  return identity;
}

export function bindNativeSessionIdentity(session: object, identity: object): void {
  NATIVE_SESSION_IDENTITIES.set(session, identity);
}

export function bindNativeSessionAlias(target: object, source: object): void {
  bindNativeSessionIdentity(target, nativeSessionIdentity(source));
}

function issueNativeCustomSurfaceReceipt(
  output: unknown,
  requestFingerprint: string,
  sessionIdentity: object,
): NativeCustomSurfaceReceipt {
  const receipt = Object.freeze({
    [nativeCustomSurfaceReceiptBrand]: true as const,
    kind: "native-custom-surface-receipt" as const,
  });
  NATIVE_CUSTOM_SURFACE_RECEIPTS.set(receipt, {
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
  if (!isReceiptObject(receipt) || receipt.kind !== "native-custom-surface-receipt") {
    throw invalid("the custom surface receipt has an invalid shape");
  }
  const record = NATIVE_CUSTOM_SURFACE_RECEIPTS.get(receipt);
  if (record === undefined) {
    throw invalid("the custom surface receipt was not issued by the loaded native session");
  }
  if (record.sessionIdentity !== nativeSessionIdentity(session)) {
    throw invalid("the custom surface receipt belongs to a different native session");
  }
  if (record.requestFingerprint !== nativeCustomSurfaceRequestFingerprint(request)) {
    throw invalid("the custom surface receipt belongs to a different render descriptor");
  }
  NATIVE_CUSTOM_SURFACE_RECEIPTS.delete(receipt);
  return record.output;
}

function isReceiptObject(value: unknown): value is NativeCustomSurfaceReceipt {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const kind = Object.getOwnPropertyDescriptor(value, "kind");
  const brand = Object.getOwnPropertyDescriptor(value, nativeCustomSurfaceReceiptBrand);
  return (
    kind !== undefined &&
    "value" in kind &&
    brand !== undefined &&
    "value" in brand &&
    brand.value === true
  );
}

function nativeCustomSurfaceOutputValue(
  value: Readonly<Record<string, unknown>>,
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): unknown {
  validateNativeCustomSurfaceOutput(value, request, artifactPath, invalidArtifact);
  const cells = nativeDataProperty(value, "cells", artifactPath, invalidArtifact);
  const runs = nativeDataProperty(value, "runs", artifactPath, invalidArtifact);
  const clipped = nativeDataProperty(value, "clipped", artifactPath, invalidArtifact);
  const malformedTextClusters =
    nativeDataProperty(value, "malformedTextClusters", artifactPath, invalidArtifact) ??
    nativeDataProperty(value, "malformed_text_clusters", artifactPath, invalidArtifact);
  const frameHash =
    nativeDataProperty(value, "frameHash", artifactPath, invalidArtifact) ??
    nativeDataProperty(value, "frame_hash", artifactPath, invalidArtifact);
  const spans = nativeDataProperty(value, "spans", artifactPath, invalidArtifact);
  const profile = nativeDataProperty(value, "profile", artifactPath, invalidArtifact);
  const columns = nativeDataProperty(value, "columns", artifactPath, invalidArtifact);
  const rows = nativeDataProperty(value, "rows", artifactPath, invalidArtifact);
  const evidence = {
    authority: "native" as const,
    ...(columns === undefined ? {} : { columns }),
    ...(frameHash === undefined ? {} : { frameHash }),
    ...(profile === undefined ? {} : { profile }),
    ...(rows === undefined ? {} : { rows }),
    ...(spans === undefined ? {} : { spans }),
  };
  return {
    ...(cells === undefined ? {} : { cells }),
    ...(clipped === undefined ? {} : { clipped }),
    ...(malformedTextClusters === undefined ? {} : { malformedTextClusters }),
    evidence,
    ...(runs === undefined ? {} : { runs }),
  };
}

export function nativeOptionalCustomSurfaceMethod(
  renderCustomSurface: unknown,
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  sessionIdentity: object,
  invalidArtifact: (message: string, artifactPath: string) => Error,
):
  | Readonly<{
      readonly renderCustomSurface: (
        request: NativeCustomSurfaceRenderRequest,
      ) => NativeCustomSurfaceReceipt;
    }>
  | Record<string, never> {
  if (!isFunction(renderCustomSurface)) return {};
  return {
    renderCustomSurface(request: NativeCustomSurfaceRenderRequest): NativeCustomSurfaceReceipt {
      validateNativeCustomSurfaceRequest(request, artifactPath, invalidArtifact);
      const requestFingerprint = nativeCustomSurfaceRequestFingerprint(request);
      const output = renderCustomSurface.call(value, request);
      if (!isPlainRecord(output)) {
        throw invalidArtifact(
          "the artifact returned an invalid custom surface receipt",
          artifactPath,
        );
      }
      return issueNativeCustomSurfaceReceipt(
        nativeCustomSurfaceOutputValue(output, request, artifactPath, invalidArtifact),
        requestFingerprint,
        sessionIdentity,
      );
    },
  };
}

function nativeDataProperty(
  value: Readonly<Record<string, unknown>>,
  key: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) {
    throw invalidArtifact(
      `the artifact returned an accessor custom surface field (${key})`,
      artifactPath,
    );
  }
  return descriptor.value;
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

function isPlainRecord(value: unknown): value is NativeCustomSurfaceRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}
