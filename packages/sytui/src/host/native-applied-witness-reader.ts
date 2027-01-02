import type { NativeAppliedCommit, NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionValue } from "./native-session-types.ts";
import { nativeAppliedCommit } from "./native-applied-commit.ts";
import { nativeCellOpacityCall } from "./native-cell-opacity-error.ts";
import { isCanonicalUint64, isFunction, isRecord } from "../runtime/guards.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeSessionReceiverGuard = (receiver: unknown) => void;

// Lets a later read with the drained transaction skip marshalling the whole frame again.
export const drainedWitnesses = new WeakMap<object, NativeAppliedCommit>();

const appliedWitnessCache = new WeakMap<
  object,
  { readonly epoch: number; readonly value: NativeAppliedCommit | null }
>();

type AppliedCommitReader = NonNullable<NativeSessionHandle["lastAppliedCommit"]>;
type AppliedCommitSource = Pick<NativeSessionHandle, "lastAppliedCommit">;

/** Which commit was applied, without what it placed and drew. */
type AppliedCommitWitness = Readonly<Record<"transaction" | "sceneRevision" | "rootEpoch", string>>;
type WitnessReader = () => AppliedCommitWitness | null;

// Kept beside the public method: which commit was applied last costs nothing to ask this way.
const witnessReaders = new WeakMap<AppliedCommitReader, WitnessReader>();

/** Lets `wrapper`, which calls `read` for another receiver, be asked for the witness too. */
export function carryAppliedWitness(wrapper: AppliedCommitReader, read: AppliedCommitReader): void {
  const known = witnessReaders.get(read);
  if (known !== undefined) witnessReaders.set(wrapper, known);
}

/** Which commit `session` applied last; the commit itself is read only where nothing else tells. */
export function lastAppliedWitness(session: AppliedCommitSource): AppliedCommitWitness | null {
  const read = session.lastAppliedCommit;
  if (read === undefined) return null;
  const witnessOf = witnessReaders.get(read);
  return witnessOf === undefined ? read.call(session) : witnessOf();
}

/**
 * What `session.lastAppliedCommit()` gives when its transaction is `transaction`, else `null`. A
 * later commit is then not read whole only to find that it is another one.
 */
export function appliedCommitOf(
  session: AppliedCommitSource | null,
  transaction: string,
): NativeAppliedCommit | null {
  if (session === null || lastAppliedWitness(session)?.transaction !== transaction) return null;
  const applied = session.lastAppliedCommit?.();
  return applied?.transaction === transaction ? applied : null;
}

function appliedCommitWitness(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): AppliedCommitWitness | null {
  if (value === null || value === undefined) return null;
  if (isRecord(value)) {
    const { transaction, sceneRevision, rootEpoch } = value;
    if (
      isCanonicalUint64(transaction) &&
      isCanonicalUint64(sceneRevision) &&
      isCanonicalUint64(rootEpoch)
    ) {
      return { transaction, sceneRevision, rootEpoch };
    }
  }
  throw invalidArtifact("the native session returned a malformed commit witness", artifactPath);
}

export function nativeOptionalAppliedCommit(
  value: unknown,
  session: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "lastAppliedCommit"> {
  if (!isFunction(value)) return {};
  const nativeWitness = session.lastAppliedCommitWitness;
  const witnessOf: WitnessReader | null = isFunction(nativeWitness)
    ? () =>
        appliedCommitWitness(
          nativeCellOpacityCall(() => nativeWitness.call(session)),
          artifactPath,
          invalidArtifact,
        )
    : null;
  const read = function (this: unknown): NativeAppliedCommit | null {
    receiverGuard(this);
    const epochFn = session.lastAppliedCommitEpoch;
    // The witness carries the whole frame; re-marshalling it per call dominated keystroke time.
    const epoch = isFunction(epochFn) ? nativeCellOpacityCall(() => epochFn.call(session)) : null;
    const hit = appliedWitnessCache.get(session);
    if (epoch !== null && hit !== undefined && hit.epoch === epoch) return hit.value;
    const drained = drainedWitnesses.get(session);
    const transaction = drained === undefined ? null : witnessOf?.()?.transaction;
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
  };
  if (witnessOf !== null) witnessReaders.set(read, witnessOf);
  return { lastAppliedCommit: read };
}
