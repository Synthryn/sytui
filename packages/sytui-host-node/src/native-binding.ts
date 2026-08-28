import type { NativeArtifactIdentity } from "./native-artifact-identity.ts";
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

const defineProperty = Object.defineProperty;
const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const freeze = Object.freeze;
const NativeWeakSet = WeakSet;
const apply = Reflect.apply;

type WeakSetAdd = (this: WeakSet<object>, value: object) => WeakSet<object>;
type WeakSetHas = (this: WeakSet<object>, value: object) => boolean;

function isWeakSetAdd(value: unknown): value is WeakSetAdd {
  return typeof value === "function";
}

function isWeakSetHas(value: unknown): value is WeakSetHas {
  return typeof value === "function";
}

const weakSetAddCandidate: unknown = getOwnPropertyDescriptor(
  NativeWeakSet.prototype,
  "add",
)?.value;
const weakSetHasCandidate: unknown = getOwnPropertyDescriptor(
  NativeWeakSet.prototype,
  "has",
)?.value;
if (!isWeakSetAdd(weakSetAddCandidate) || !isWeakSetHas(weakSetHasCandidate)) {
  throw new Error("native session receiver brand intrinsics are unavailable");
}
const weakSetAdd = weakSetAddCandidate;
const weakSetHas = weakSetHasCandidate;

type LoadedSessionOperation = (...args: readonly never[]) => unknown;

function defineLoadedSessionMethod(
  target: NativeSessionHandle,
  name: string,
  receiverGuard: NativeSessionReceiverGuard,
  operation: LoadedSessionOperation,
): void {
  defineProperty(target, name, {
    configurable: false,
    enumerable: false,
    value: function (this: unknown, ...args: readonly unknown[]): unknown {
      receiverGuard(this);
      return apply(operation, undefined, args);
    },
    writable: false,
  });
}

function installLoadedSessionDelegates(
  target: NativeSessionHandle,
  handle: NativeSessionHandle,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  defineLoadedSessionMethod(target, "dispose", receiverGuard, () => handle.dispose());
  defineLoadedSessionMethod(target, "close", receiverGuard, () => handle.close());
  defineLoadedSessionMethod(target, "isDisposed", receiverGuard, () => handle.isDisposed());
  defineLoadedSessionMethod(target, "commit", receiverGuard, (bytes: Uint8Array) =>
    handle.commit(bytes),
  );
  defineLoadedSessionMethod(target, "drainEvents", receiverGuard, (maximum: number) =>
    handle.drainEvents(maximum),
  );
  defineLoadedSessionMethod(target, "pendingEvents", receiverGuard, () => handle.pendingEvents());
  if (handle.pendingReadyEvents === undefined) {
    defineLoadedSessionMethod(target, "pendingReadyEvents", receiverGuard, () =>
      handle.pendingEvents(),
    );
  }
  defineLoadedSessionMethod(target, "feedInput", receiverGuard, (bytes: Uint8Array) =>
    handle.feedInput(bytes),
  );
  defineLoadedSessionMethod(target, "drainInputEvents", receiverGuard, (maximum: number) =>
    handle.drainInputEvents(maximum),
  );
  defineLoadedSessionMethod(target, "pendingInputEvents", receiverGuard, () =>
    handle.pendingInputEvents(),
  );
  if (handle.pendingReadyInputEvents === undefined) {
    defineLoadedSessionMethod(target, "pendingReadyInputEvents", receiverGuard, () =>
      handle.pendingInputEvents(),
    );
  }
  defineLoadedSessionMethod(target, "resize", receiverGuard, (columns: number, rows: number) =>
    handle.resize(columns, rows),
  );
  defineLoadedSessionMethod(target, "drainOutput", receiverGuard, (maximum: number) =>
    handle.drainOutput(maximum),
  );
  defineLoadedSessionMethod(target, "pendingOutput", receiverGuard, () => handle.pendingOutput());
  defineLoadedSessionMethod(target, "lastFrameRevision", receiverGuard, () =>
    handle.lastFrameRevision(),
  );
  defineLoadedSessionMethod(target, "diagnostics", receiverGuard, () => handle.diagnostics());
  defineLoadedSessionMethod(
    target,
    "setWakeHandler",
    receiverGuard,
    (handler: (() => void) | null) => handle.setWakeHandler(handler),
  );
  defineLoadedSessionMethod(target, "wakeCount", receiverGuard, () => handle.wakeCount());
}

export function loadedNativeSession(
  nativeSessionConstructor: NativeSessionConstructor,
  artifactPath: string,
  artifactIdentity: NativeArtifactIdentity | undefined,
): new () => NativeSessionHandle {
  const receivers = new NativeWeakSet<object>();
  const LoadedNativeSession = class LoadedNativeSession implements NativeSessionHandle {
    readonly #handle: NativeSessionHandle;

    constructor() {
      this.#handle = nativeSessionHandle(
        new nativeSessionConstructor(),
        artifactPath,
        artifactIdentity,
      );
      apply(weakSetAdd, receivers, [this]);
      const receiverGuard: NativeSessionReceiverGuard = (receiver: unknown): void => {
        if (
          (typeof receiver !== "object" && typeof receiver !== "function") ||
          receiver === null ||
          !apply(weakSetHas, receivers, [receiver])
        ) {
          throw new TypeError("native session method called with an invalid receiver");
        }
      };

      const handle = this.#handle;
      defineProperty(this, "artifactIdentity", {
        configurable: false,
        enumerable: false,
        get(this: unknown): NativeArtifactIdentity | undefined {
          receiverGuard(this);
          return artifactIdentity;
        },
        set: undefined,
      });
      installLoadedSessionDelegates(this, handle, receiverGuard);
      installNativeLoadedSessionMethods(this, this.#handle, receiverGuard);
      freeze(this);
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
  freeze(LoadedNativeSession.prototype);
  freeze(LoadedNativeSession);
  return LoadedNativeSession;
}
