import { drainedWitnesses } from "./native-applied-witness-reader.ts";
import { nativeOutputCommitCall } from "./native-cell-opacity-error.ts";
import type { NativeFrameFetch } from "./native-frame.ts";
import type { NativeGeometryAssembler } from "./native-geometry-assembler.ts";
import type { NativeSemanticEvent } from "./native-public-types.ts";
import { nativeSemanticEvents } from "./native-session-witness.ts";

/** Drains native events, assembling geometry deltas; a failure resets both baselines. */
export function nativeDrainEvents(
  session: object,
  drain: () => unknown,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
  geometry: NativeGeometryAssembler,
  resetHostGeometry: ((this: unknown) => unknown) | undefined,
): readonly NativeSemanticEvent[] {
  const drained = nativeOutputCommitCall(drain);
  const frameSnapshot = "frameSnapshot" in session ? session.frameSnapshot : undefined;
  const fetchFrame: NativeFrameFetch = (frameHash) => {
    if (typeof frameSnapshot !== "function") {
      throw invalidArtifact("the artifact cannot read a drained native frame", artifactPath);
    }
    return nativeOutputCommitCall((): unknown => frameSnapshot.call(session, frameHash));
  };
  try {
    return nativeSemanticEvents(
      drained,
      artifactPath,
      invalidArtifact,
      (applied) => drainedWitnesses.set(session, applied),
      geometry,
      fetchFrame,
    );
  } catch (cause: unknown) {
    // The native baseline already advanced past events this host could not apply.
    geometry.reset();
    resetHostGeometry?.call(session);
    throw cause;
  }
}
