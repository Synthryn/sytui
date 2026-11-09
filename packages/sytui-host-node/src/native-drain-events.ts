import { drainedWitnesses } from "./native-applied-witness-reader.ts";
import { nativeOutputCommitCall } from "./native-cell-opacity-error.ts";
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
  try {
    return nativeSemanticEvents(
      drained,
      artifactPath,
      invalidArtifact,
      (applied) => drainedWitnesses.set(session, applied),
      geometry,
    );
  } catch (cause: unknown) {
    // The native baseline already advanced past events this host could not apply.
    geometry.reset();
    resetHostGeometry?.call(session);
    throw cause;
  }
}
