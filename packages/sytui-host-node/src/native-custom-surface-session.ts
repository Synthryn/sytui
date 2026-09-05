import {
  registerCustomSurfaceNativeReceipt,
  type CustomSurfaceNativeSessionCapability,
} from "@sytui/core/_private/custom-surface";

import {
  bindNativeCustomSurfaceSession,
  isNativeCustomSurfaceRenderRequest,
  nativeCustomSurfaceReceiptOperation,
  nativeCustomSurfaceRequestDescriptor,
  type NativeCustomSurfaceRenderRequest,
  type NativeCustomSurfaceRequest,
  type NativeCustomSurfaceSessionAdapter,
} from "./native-custom-surface-private.ts";
import { nativeCustomSurfaceOutputValue } from "./native-custom-surface-output.ts";
import {
  freezeNativeCustomSurfaceRequest,
  nativeCustomSurfaceRequestFingerprint,
} from "./native-custom-surface-request.ts";
import {
  nativeRecord,
  validateNativeCustomSurfaceRequest,
} from "./native-custom-surface-validation.ts";
import type { NativeSessionValue } from "./native-session-types.ts";

interface NativeCustomSurfaceReceiptRecord {
  readonly descriptor: object;
  readonly output: unknown;
  readonly requestFingerprint: string;
  readonly sessionIdentity: object;
}

type NativeCustomSurfaceReceipt = (token?: unknown) => boolean;
type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeDisposedError = () => Error;

const NATIVE_CUSTOM_SURFACE_RECEIPTS = new WeakMap<object, NativeCustomSurfaceReceiptRecord>();

function issueNativeCustomSurfaceReceipt(
  output: unknown,
  descriptor: object,
  requestFingerprint: string,
  sessionIdentity: object,
): NativeCustomSurfaceReceipt {
  const token = Object.freeze({});
  const receipt = (candidate?: unknown): boolean => candidate === token;
  Object.freeze(receipt);
  NATIVE_CUSTOM_SURFACE_RECEIPTS.set(receipt, {
    descriptor,
    output,
    requestFingerprint,
    sessionIdentity,
  });
  return receipt;
}

function takeNativeCustomSurfaceReceipt(
  receipt: unknown,
  request: NativeCustomSurfaceRenderRequest,
  sessionIdentity: object,
  artifactPath: string,
  invalid: (message: string) => Error,
  invalidNativeArtifact: NativeArtifactFailure,
): unknown {
  if (typeof receipt !== "function") {
    throw invalid("the custom surface receipt has an invalid shape");
  }
  const record = NATIVE_CUSTOM_SURFACE_RECEIPTS.get(receipt);
  if (record === undefined) {
    throw invalid("the custom surface receipt was not issued by the loaded native session");
  }
  if (record.sessionIdentity !== sessionIdentity) {
    throw invalid("the custom surface receipt belongs to a different native session");
  }
  const descriptor = nativeCustomSurfaceRequestDescriptor(request);
  if (descriptor === undefined) {
    throw invalid("the custom surface request was not issued by the private host adapter");
  }
  if (record.descriptor !== descriptor) {
    throw invalid("the custom surface receipt belongs to a different render descriptor");
  }
  validateNativeCustomSurfaceRequest(request, artifactPath, invalidNativeArtifact);
  const canonicalRequest = freezeNativeCustomSurfaceRequest(request);
  if (record.requestFingerprint !== nativeCustomSurfaceRequestFingerprint(canonicalRequest)) {
    throw invalid("the custom surface receipt belongs to a different render descriptor");
  }
  NATIVE_CUSTOM_SURFACE_RECEIPTS.delete(receipt);
  return record.output;
}

export function nativeCustomSurfaceSessionAdapter(
  renderCustomSurface: unknown,
  value: NativeSessionValue,
  artifactPath: string,
  sessionIdentity: CustomSurfaceNativeSessionCapability,
  isDisposed: () => boolean,
  invalidNativeArtifact: NativeArtifactFailure,
  disposedError: NativeDisposedError,
): NativeCustomSurfaceSessionAdapter | undefined {
  if (!isFunction(renderCustomSurface)) return undefined;
  const invalidArtifact = (message: string): Error => invalidNativeArtifact(message, artifactPath);
  return Object.freeze({
    sessionIdentity,
    render(request: NativeCustomSurfaceRequest): unknown {
      if (isDisposed()) throw disposedError();
      const operation = nativeCustomSurfaceReceiptOperation(request);
      if (operation !== undefined) {
        return takeNativeCustomSurfaceReceipt(
          operation.receipt,
          operation.request,
          sessionIdentity,
          artifactPath,
          invalidArtifact,
          invalidNativeArtifact,
        );
      }

      const descriptor = nativeCustomSurfaceRequestDescriptor(request);
      if (descriptor === undefined || !isNativeCustomSurfaceRenderRequest(request)) {
        throw invalidArtifact(
          "the custom surface request was not issued by the private host adapter",
        );
      }
      validateNativeCustomSurfaceRequest(request, artifactPath, invalidNativeArtifact);
      const canonicalRequest = freezeNativeCustomSurfaceRequest(request);
      const requestFingerprint = nativeCustomSurfaceRequestFingerprint(canonicalRequest);
      const output = nativeRecord(
        renderCustomSurface.call(value, canonicalRequest),
        "native custom surface output",
        artifactPath,
        invalidNativeArtifact,
      );
      const receipt = issueNativeCustomSurfaceReceipt(
        nativeCustomSurfaceOutputValue(output, canonicalRequest, artifactPath, invalidArtifact),
        descriptor,
        requestFingerprint,
        sessionIdentity,
      );
      registerCustomSurfaceNativeReceipt(descriptor, receipt, sessionIdentity);
      return receipt;
    },
  });
}

export function nativeSurfaceAdapter(
  session: object,
  value: NativeSessionValue,
  artifactPath: string,
  isDisposed: () => boolean,
  invalidNativeArtifact: NativeArtifactFailure,
  disposedError: NativeDisposedError,
  registerSession: (identity: object) => void,
): void {
  const sessionIdentity = Object.freeze({});
  const adapter = nativeCustomSurfaceSessionAdapter(
    value.render_custom_surface ?? value.renderCustomSurface,
    value,
    artifactPath,
    sessionIdentity,
    isDisposed,
    invalidNativeArtifact,
    disposedError,
  );
  registerSession(sessionIdentity);
  if (adapter !== undefined) bindNativeCustomSurfaceSession(session, adapter);
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}
