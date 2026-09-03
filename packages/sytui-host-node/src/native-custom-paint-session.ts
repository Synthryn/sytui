import {
  bindNativeCustomPaintSession,
  type NativeCustomPaintMutationReceipt,
  type NativeCustomPaintMutationRequest,
  type NativeCustomPaintSessionAdapter,
} from "./native-custom-paint-private.ts";
import type { NativeSessionValue } from "./native-session-types.ts";
import { nativeCommitAcknowledgement } from "./native-commit.ts";
import { NativeLoaderError } from "./native.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeDisposedError = () => Error;
type NativeCommitAcknowledgementParser = (
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
) => {
  readonly accepted: boolean;
  readonly transaction: string;
  readonly queued: number;
  readonly woke: boolean;
};

/** Build the adapter for a loaded native session's optional custom-paint method. */
export function nativePaintAdapter(
  value: NativeSessionValue,
  artifactPath: string,
  isDisposed: () => boolean,
): NativeCustomPaintSessionAdapter | undefined {
  return nativeCustomPaintSessionAdapter(
    value.commit_custom_paint ?? value.commitCustomPaint,
    value,
    artifactPath,
    Object.freeze({}),
    isDisposed,
    nativeCommitAcknowledgement,
    nativePaintArtifactFailure,
    nativeCustomPaintDisposedError,
  );
}

export function bindNativePaintSession(
  session: object,
  value: NativeSessionValue,
  artifactPath: string,
  isDisposed: () => boolean,
): void {
  const adapter = nativePaintAdapter(value, artifactPath, isDisposed);
  if (adapter !== undefined) bindNativeCustomPaintSession(session, adapter);
}

function nativePaintArtifactFailure(message: string, artifactPath: string): Error {
  return new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, artifactPath);
}

function nativeCustomPaintDisposedError(): NativeLoaderError {
  return new NativeLoaderError(
    "SYTUI_NATIVE_API_UNSUPPORTED",
    "the native session is already disposed",
  );
}

/** Bind the raw N-API custom-paint method behind an immutable host adapter. */
export function nativeCustomPaintSessionAdapter(
  commitCustomPaint: unknown,
  nativeValue: object,
  artifactPath: string,
  sessionIdentity: object,
  isDisposed: () => boolean,
  parseAcknowledgement: NativeCommitAcknowledgementParser,
  invalidNativeArtifact: NativeArtifactFailure,
  disposedError: NativeDisposedError,
): NativeCustomPaintSessionAdapter | undefined {
  if (typeof commitCustomPaint !== "function") return undefined;
  const invalidArtifact = (message: string): Error => invalidNativeArtifact(message, artifactPath);
  return Object.freeze({
    sessionIdentity,
    commit(request: NativeCustomPaintMutationRequest): NativeCustomPaintMutationReceipt {
      if (isDisposed()) throw disposedError();
      if (request === null || typeof request !== "object" || Array.isArray(request)) {
        throw invalidArtifact("the custom paint mutation request was not a plain object");
      }
      const canonical = Object.freeze({ ...request });
      const acknowledgement = parseAcknowledgement(
        Reflect.apply(commitCustomPaint, nativeValue, [canonical]),
        artifactPath,
        invalidNativeArtifact,
      );
      return Object.freeze({ kind: "custom-paint-mutation", ...acknowledgement });
    },
  });
}
