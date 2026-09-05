import { nativeCustomPaintSession } from "./native-custom-paint-private.ts";
import {
  bindNativePixelSurfaceAdapter,
  createNativePixelSurfaceAdapter,
} from "./native-pixel-surface-private.ts";
import type { NativeSessionValue } from "./native-session-types.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

/** Bind pixel operations only when the same loaded session owns custom Paint. */
export function bindNativePixelSurfaceSession(
  session: object,
  value: NativeSessionValue,
  artifactPath: string,
  isDisposed: () => boolean,
  invalidNativeArtifact: NativeArtifactFailure,
  disposedError: () => Error,
): void {
  const customPaint = nativeCustomPaintSession(session);
  const adapter = createNativePixelSurfaceAdapter(
    value,
    artifactPath,
    customPaint?.sessionIdentity,
    isDisposed,
    invalidNativeArtifact,
    disposedError,
  );
  if (adapter !== undefined) bindNativePixelSurfaceAdapter(session, adapter);
}
