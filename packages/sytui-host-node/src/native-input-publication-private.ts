import type { NativeCommitEvidence } from "./native-interaction-evidence.ts";
import { attachNativeRecordHitTest, MAX_NATIVE_INPUT_ADMISSIONS } from "./native-input-private.ts";
import type { NativeRecoveryFence } from "./native-recovery-fence.ts";

export { attachNativeRecordHitTest, MAX_NATIVE_INPUT_ADMISSIONS };

export interface NativeInputPublicationTransport {
  readonly notifyPublished: (commit: NativeCommitEvidence | null) => void;
  readonly setRouteIdentity: (identity: object | null) => boolean;
  readonly cancel: (rootEpoch?: string) => boolean;
  readonly hasPending: () => boolean;
  readonly hasActive: () => boolean;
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
      notifyPublished: (commit: NativeCommitEvidence | null) => fence.notifyPublished(commit),
      setRouteIdentity: (identity: object | null) => fence.setRouteIdentity(identity),
      cancel: (rootEpoch?: string) => fence.cancelInputs(rootEpoch),
      hasPending: () => fence.hasInputWork(),
      hasActive: () => fence.hasActiveInput(),
      whenIdle: () => fence.whenInputsIdle(),
    }),
  );
}

export function getNativeInputPublicationTransport(
  orchestrator: object | null,
): NativeInputPublicationTransport | null {
  return orchestrator === null ? null : (transports.get(orchestrator) ?? null);
}
