import {
  freezeNativeArtifactValue,
  type NativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import {
  installNativeLoadedSessionMethods,
  type NativeSessionReceiverGuard,
} from "./native-loaded-session.ts";
import {
  nativeSessionHandle,
  type NativeCommitAcknowledgement,
  type NativeResizeAcknowledgement,
  type NativeSemanticEvent,
  type NativeSessionDiagnostics,
  type NativeSessionHandle,
} from "./native.ts";
type NativeSessionConstructor = new () => unknown;

export function loadedNativeSession(
  nativeSessionConstructor: NativeSessionConstructor,
  artifactPath: string,
  artifactIdentity: NativeArtifactIdentity | undefined,
): new () => NativeSessionHandle {
  return class LoadedNativeSession implements NativeSessionHandle {
    readonly #handle: NativeSessionHandle;

    constructor() {
      this.#handle = nativeSessionHandle(
        new nativeSessionConstructor(),
        artifactPath,
        artifactIdentity,
      );
      const receiverGuard: NativeSessionReceiverGuard = (receiver: unknown): void => {
        if (receiver !== this) {
          throw new TypeError("native session method called with an invalid receiver");
        }
      };
      installNativeLoadedSessionMethods(this, this.#handle, receiverGuard);
      freezeNativeArtifactValue(this, artifactIdentity, receiverGuard);
    }

    get artifactIdentity(): NativeArtifactIdentity | undefined {
      void this.#handle;
      return artifactIdentity;
    }

    dispose(): void {
      this.#handle.dispose();
    }

    close(): void {
      this.#handle.close();
    }

    isDisposed(): boolean {
      return this.#handle.isDisposed();
    }

    commit(bytes: Uint8Array): NativeCommitAcknowledgement {
      return this.#handle.commit(bytes);
    }

    drainEvents(maximum: number): readonly NativeSemanticEvent[] {
      return this.#handle.drainEvents(maximum);
    }

    pendingEvents(): number {
      return this.#handle.pendingEvents();
    }

    pendingReadyEvents(): number {
      return this.#handle.pendingReadyEvents?.() ?? this.#handle.pendingEvents();
    }

    feedInput(bytes: Uint8Array): number {
      return this.#handle.feedInput(bytes);
    }

    drainInputEvents(maximum: number): Uint8Array {
      return this.#handle.drainInputEvents(maximum);
    }

    pendingInputEvents(): number {
      return this.#handle.pendingInputEvents();
    }

    pendingReadyInputEvents(): number {
      return this.#handle.pendingReadyInputEvents?.() ?? this.#handle.pendingInputEvents();
    }

    resize(columns: number, rows: number): NativeResizeAcknowledgement {
      return this.#handle.resize(columns, rows);
    }

    drainOutput(maximum: number): Uint8Array {
      return this.#handle.drainOutput(maximum);
    }

    pendingOutput(): number {
      return this.#handle.pendingOutput();
    }

    lastFrameRevision(): string | null {
      return this.#handle.lastFrameRevision();
    }

    diagnostics(): NativeSessionDiagnostics {
      return this.#handle.diagnostics();
    }

    setWakeHandler(handler: (() => void) | null): void {
      this.#handle.setWakeHandler(handler);
    }

    wakeCount(): number {
      return this.#handle.wakeCount();
    }
  };
}
