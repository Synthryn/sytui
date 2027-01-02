import type { NativeAppliedCommit, NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionValue } from "./native-session-types.ts";
import { nativeAppliedCommit } from "./native-applied-commit.ts";
import { nativeCellOpacityCall } from "./native-cell-opacity-error.ts";
import { isFunction } from "../runtime/guards.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeSessionReceiverGuard = (receiver: unknown) => void;

// Lets a later read with the drained transaction skip marshalling the whole frame again.
export const drainedWitnesses = new WeakMap<object, NativeAppliedCommit>();

const appliedWitnessCache = new WeakMap<
  object,
  { readonly epoch: number; readonly value: NativeAppliedCommit | null }
>();

type AppliedCommitReader = NonNullable<NativeSessionHandle["lastAppliedCommit"]>;
type TransactionReader = () => unknown;

// Kept beside the public method: which commit was applied last costs nothing to ask this way.
const transactionReaders = new WeakMap<AppliedCommitReader, TransactionReader>();

/** Lets `wrapper`, which calls `read` for another receiver, be asked for the transaction too. */
export function carryAppliedTransaction(
  wrapper: AppliedCommitReader,
  read: AppliedCommitReader,
): void {
  const known = transactionReaders.get(read);
  if (known !== undefined) transactionReaders.set(wrapper, known);
}

/**
 * What `session.lastAppliedCommit()` gives when its transaction is `transaction`, else `null`. A
 * later commit is then not read whole only to find that it is another one.
 */
export function appliedCommitOf(
  session: Pick<NativeSessionHandle, "lastAppliedCommit"> | null,
  transaction: string,
): NativeAppliedCommit | null {
  const read = session?.lastAppliedCommit;
  if (session === null || read === undefined) return null;
  const last = transactionReaders.get(read)?.();
  if (last !== undefined && last !== transaction) return null;
  const applied = read.call(session);
  return applied?.transaction === transaction ? applied : null;
}

export function nativeOptionalAppliedCommit(
  value: unknown,
  session: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "lastAppliedCommit"> {
  if (!isFunction(value)) return {};
  const transactionOf = session.lastAppliedCommitTransaction;
  const read = function (this: unknown): NativeAppliedCommit | null {
    receiverGuard(this);
    const epochFn = session.lastAppliedCommitEpoch;
    // The witness carries the whole frame; re-marshalling it per call dominated keystroke time.
    const epoch = isFunction(epochFn) ? nativeCellOpacityCall(() => epochFn.call(session)) : null;
    const hit = appliedWitnessCache.get(session);
    if (epoch !== null && hit !== undefined && hit.epoch === epoch) return hit.value;
    const drained = drainedWitnesses.get(session);
    const transaction =
      drained !== undefined && isFunction(transactionOf)
        ? nativeCellOpacityCall(() => transactionOf.call(session))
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
  };
  if (isFunction(transactionOf)) {
    transactionReaders.set(read, () => nativeCellOpacityCall(() => transactionOf.call(session)));
  }
  return { lastAppliedCommit: read };
}
