import type { NativeAppliedCommit, NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionValue } from "./native-session-types.ts";
import { nativeAppliedCommit } from "./native-applied-commit.ts";
import { nativeCellOpacityCall } from "./native-cell-opacity-error.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeSessionReceiverGuard = (receiver: unknown) => void;

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

/**
 * The newest drained commit witness per session. Native installs the retained witness after the
 * event drain, so a later read with the same transaction reuses this copy instead of marshalling
 * the whole frame a second time.
 */
export const drainedWitnesses = new WeakMap<object, NativeAppliedCommit>();

/** Retained witness per native session, keyed by the native epoch that produced it. */
const appliedWitnessCache = new WeakMap<
  object,
  { readonly epoch: number; readonly value: NativeAppliedCommit | null }
>();

export function nativeOptionalAppliedCommit(
  value: unknown,
  session: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "lastAppliedCommit"> {
  if (!isFunction(value)) return {};
  return {
    lastAppliedCommit(this: unknown): NativeAppliedCommit | null {
      receiverGuard(this);
      const epochFn = session.last_applied_commit_epoch ?? session.lastAppliedCommitEpoch;
      // The witness carries the whole frame; re-marshalling it per call dominated keystroke time.
      const epoch = isFunction(epochFn) ? nativeCellOpacityCall(() => epochFn.call(session)) : null;
      const hit = appliedWitnessCache.get(session);
      if (epoch !== null && hit !== undefined && hit.epoch === epoch) return hit.value;
      const txFn = session.last_applied_commit_transaction ?? session.lastAppliedCommitTransaction;
      const drained = drainedWitnesses.get(session);
      const transaction =
        drained !== undefined && isFunction(txFn)
          ? nativeCellOpacityCall(() => txFn.call(session))
          : null;
      const next =
        drained !== undefined && transaction === drained.transaction
          ? drained
          : nativeAppliedCommit(
              nativeCellOpacityCall(() => value.call(session)),
              artifactPath,
              invalidArtifact,
            );
      if (typeof epoch === "number") appliedWitnessCache.set(session, { epoch, value: next });
      return next;
    },
  };
}
