import type { NativeInputAdmission } from "./native.ts";
import type { NativeCommitEvidence } from "./native-interaction-evidence.ts";
import {
  attachNativeRecordHitTest,
  MAX_NATIVE_INPUT_ADMISSIONS,
  NativeInputIdleError,
} from "./native-input-private.ts";
import type { NativeRecoveryFence } from "./native-recovery-fence.ts";

export { attachNativeRecordHitTest, MAX_NATIVE_INPUT_ADMISSIONS, NativeInputIdleError };

export interface NativeInputPublicationTransport {
  readonly attachPublicationAuthority: () => void;
  readonly isCurrentRoute: () => boolean;
  readonly notifyPublished: (commit: NativeCommitEvidence | null) => void;
  readonly setRouteIdentity: (identity: object | null) => boolean;
  readonly cancel: (
    rootEpoch?: string,
    onCancelled?: (admissions: readonly NativeInputAdmission[] | undefined) => void,
  ) => boolean;
  readonly hasPending: () => boolean;
  readonly whenIdle: () => Promise<void>;
}

const transports = new WeakMap<object, NativeInputPublicationTransport>();

export function registerNativeInputPublicationTransport<TReason>(
  orchestrator: object,
  fence: NativeRecoveryFence<TReason>,
): void {
  transports.set(
    orchestrator,
    Object.freeze({
      attachPublicationAuthority: () => fence.attachPublicationAuthority(),
      isCurrentRoute: () => fence.isCurrentInputRoute(),
      notifyPublished: (commit: NativeCommitEvidence | null) => fence.notifyPublished(commit),
      setRouteIdentity: (identity: object | null) => fence.setRouteIdentity(identity),
      cancel: (
        rootEpoch?: string,
        onCancelled?: (admissions: readonly NativeInputAdmission[] | undefined) => void,
      ) => fence.cancelInputs(rootEpoch, onCancelled),
      hasPending: () => fence.hasInputWork(),
      whenIdle: () => fence.whenInputsIdle(),
    }),
  );
}

export function getNativeInputPublicationTransport(
  orchestrator: object | null,
): NativeInputPublicationTransport | null {
  return orchestrator === null ? null : (transports.get(orchestrator) ?? null);
}

// Frozen, validated commit contexts are reused by identity across the admission pipeline.
export { cloneNativeCommitContext, cloneNativeSnapshot } from "./native-recovery-snapshot.ts";
export { sameNativeData } from "./native-context-delta.ts";
