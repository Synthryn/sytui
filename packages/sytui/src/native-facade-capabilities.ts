import { signalOnTmuxAttach } from "./terminal-services/tmux-attach.ts";
import { takeRootProjectionDelivery } from "./native-facade-publication.ts";
import { takeSelectionPaintEvidence } from "./selection-paint-evidence.ts";
import type {
  NativeCommitEvidence,
  NativeOutputProfile,
  NativeSessionHandle,
} from "./host/index.ts";
import type { SytuiTerminalReplies } from "./react/index.ts";
import type { StyleEnvironment } from "./core/style-types.ts";
import {
  nativeFacadeCommitAuthority,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
import {
  establishNativeSessionLease,
  hasNativeSessionLease,
  markNativeSessionHostClosed,
  registerNativeSessionLease,
  releaseNativeSessionLease,
} from "./native-session-lease.ts";
import type { NativeFacadeRuntime } from "./native-facade-construction.ts";

export class NativeFacadeCapabilities<State> {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #owner: object;

  constructor(runtime: NativeFacadeRuntime<State>, owner: object) {
    this.#runtime = runtime;
    this.#owner = owner;
  }

  setStyleEnvironment(styleEnvironment: StyleEnvironment): void {
    const current = this.#runtime.styleEnvironment;
    for (const key of Object.keys(current)) Reflect.deleteProperty(current, key);
    Object.assign(current, styleEnvironment);
  }

  setOutputProfile(profile: NativeOutputProfile): void {
    this.#runtime.outputContext = { ...this.#runtime.outputContext, profile };
  }

  prepare(): void {
    const runtime = this.#runtime;
    if (runtime.nativeOutputOwnership !== "native" || runtime.session !== null) return;
    const session = runtime.sessionFactory();
    this.establishSessionLease(session);
  }

  establishSessionLease(session: NativeSessionHandle): void {
    const runtime = this.#runtime;
    establishNativeSessionLease(
      session,
      (release, leasedSession) => this.setSessionLease(release, leasedSession),
      runtime.onSessionLease,
      runtime.onSessionLeaseFailure,
    );
  }

  setSessionLease(release: () => void, session: NativeSessionHandle): void {
    const runtime = this.#runtime;
    registerNativeSessionLease(
      this.#owner,
      release,
      runtime.nativeOutputOwnership === "native",
      runtime.sessionOwnership === "app" ? session : null,
    );
    runtime.session = session;
  }

  /** `replies` tell whether this is tmux once they name the terminal or what it can do. */
  terminalAnswered(replies: SytuiTerminalReplies | null): void {
    const runtime = this.#runtime;
    if (runtime.nativeOutputOwnership !== "native" || runtime.disposing) return;
    if ((replies?.version ?? replies?.primaryAttributes ?? null) === null) return;
    runtime.stopAttachSignal ??= signalOnTmuxAttach(replies);
  }

  hasSessionLease(): boolean {
    return hasNativeSessionLease(this.#owner);
  }

  releaseSessionLease(): void {
    releaseNativeSessionLease(this.#owner);
  }

  hostClosed(): void {
    markNativeSessionHostClosed(this.#owner);
  }

  waitForFailure(): Promise<never> {
    return this.#runtime.failureSignal;
  }

  nativeCommitAuthority(): NativeFacadeCommitAuthority {
    const runtime = this.#runtime;
    return nativeFacadeCommitAuthority({
      artifacts: runtime.interaction?.artifacts,
      committedRootCommit: runtime.committedRootCommit,
      preparedRootCommit: runtime.preparedRootCommit,
      viewport: runtime.viewport,
    });
  }

  setLastNativeCommit(commit: NativeCommitEvidence | null): void {
    const runtime = this.#runtime;
    const paint = takeSelectionPaintEvidence(commit);
    const projected = takeRootProjectionDelivery(runtime.interaction, commit);
    let delivered = false;
    try {
      runtime.lastNativeCommit = commit;
      runtime.nativeInputCallbacks.notifyNativeCommitPublished(commit);
      if (commit === null) runtime.onAcceptedAppliedCommit?.(null);
      const frame = commit?.nativeFrame ?? null;
      if (frame !== runtime.publishedSelectionFrame) {
        runtime.publishedSelectionFrame = frame;
        runtime.selectionFrame?.(frame, paint);
      }
      delivered = true;
    } finally {
      projected?.(delivered);
    }
  }
}
