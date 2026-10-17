import { takeSelectionPaintEvidence } from "./selection-paint.ts";
import type {
  NativeCommitEvidence,
  NativeOutputProfile,
  NativeSessionHandle,
} from "@sytui/host-node";
import type { StyleEnvironment } from "@sytui/core";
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

/** Wires native session, output, source, and render capability state. */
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
      committedViewport: runtime.committedViewport,
      preparedRootCommit: runtime.preparedRootCommit,
      rootCommitSource: runtime.rootCommitSource,
      viewport: runtime.viewport,
    });
  }

  setLastNativeCommit(commit: NativeCommitEvidence | null): void {
    const runtime = this.#runtime;
    const paint = takeSelectionPaintEvidence(commit);
    runtime.lastNativeCommit = commit;
    runtime.nativeInputCallbacks.notifyNativeCommitPublished(commit);
    if (commit === null) runtime.onAcceptedAppliedCommit?.(null);
    const frame = commit?.nativeFrame ?? null;
    if (frame === runtime.publishedSelectionFrame) return;
    runtime.publishedSelectionFrame = frame;
    runtime.selectionFrame?.(frame, paint);
  }
}
