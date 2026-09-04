import { encodeSliceMutationBatch, type HostIdentityResult } from "@sytui/jsx";
import type {
  NativeCommitAcknowledgement,
  NativeCommitContext,
  NativeSessionHandle,
} from "@sytui/host-node";

/** Rebase final cleanup after native recovery or overlay commits overtook JSX allocation. */
export function disposalBytes(
  disposal: HostIdentityResult,
  session: NativeSessionHandle,
  fallbackTransaction: string | null,
): Uint8Array {
  const lastTransaction = session.lastAppliedCommit?.()?.transaction ?? fallbackTransaction;
  const lastApplied = BigInt(lastTransaction ?? "0");
  const operations = disposal.batch.operations.map((operation) =>
    operation.kind === "commit" && operation.transaction <= lastApplied
      ? Object.freeze({ ...operation, transaction: lastApplied + 1n })
      : operation,
  );
  return encodeSliceMutationBatch(
    Object.freeze({ revision: disposal.batch.revision, operations: Object.freeze(operations) }),
  );
}

export function commitDisposal(
  session: NativeSessionHandle,
  disposal: HostIdentityResult,
  previousContext: NativeCommitContext | null,
  fallbackTransaction: string | null,
): NativeCommitAcknowledgement {
  const bytes = disposalBytes(disposal, session, fallbackTransaction);
  const contextualCommit = session.commitWithContext;
  if (previousContext === null || contextualCommit === undefined) return session.commit(bytes);
  const context: NativeCommitContext = Object.freeze({
    sessionGeneration: previousContext.sessionGeneration,
    sceneRevision: previousContext.sceneRevision,
    rootEpoch: previousContext.rootEpoch,
    columns: previousContext.columns,
    rows: previousContext.rows,
    ...(previousContext.colorDepth === undefined ? {} : { colorDepth: previousContext.colorDepth }),
    ...(previousContext.noColor === undefined ? {} : { noColor: previousContext.noColor }),
    ...(previousContext.profile === undefined ? {} : { profile: previousContext.profile }),
    ...(previousContext.unicodeProfile === undefined
      ? {}
      : { unicodeProfile: previousContext.unicodeProfile }),
    ...(previousContext.capabilitySnapshot === undefined
      ? {}
      : { capabilitySnapshot: previousContext.capabilitySnapshot }),
    ...(previousContext.modes === undefined ? {} : { modes: previousContext.modes }),
    fullFrame: true,
  });
  return contextualCommit.call(session, bytes, context);
}
