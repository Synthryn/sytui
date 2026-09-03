import type { NativeArtifactIdentity } from "./native-artifact-identity.ts";
import {
  bindNativeCustomSurfaceSession,
  nativeCustomSurfaceSession,
} from "./native-custom-surface-private.ts";
import {
  bindNativeCustomPaintSession,
  nativeCustomPaintSession,
  type NativeCustomPaintNodeRequest,
  type NativeCustomPaintRegistrationInput,
  type NativeCustomPaintRegistryHandle,
} from "./native-custom-paint-private.ts";
import {
  installNativeLoadedSessionMethods,
  type NativeSessionReceiverGuard,
} from "./native-loaded-session.ts";
import {
  nativeSessionHandle,
  NativeLoaderError,
  registerLoadedNativeSession,
  type NativeCommitAcknowledgement,
  type NativeResizeAcknowledgement,
  type NativeSemanticEvent,
  type NativeSessionDiagnostics,
  type NativeSessionHandle,
} from "./native.ts";
import type {
  NativeStyleRegistryHandle,
  NativeStyleRegistryRegistrationInput,
} from "./native-style-registry-private.ts";
type NativeSessionConstructor = new () => unknown;

const defineProperty = Object.defineProperty;
const freeze = Object.freeze;
const apply = Reflect.apply;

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
  const LoadedNativeSession = class LoadedNativeSession implements NativeSessionHandle {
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

      const handle = this.#handle;
      const customSurfaceAdapter = nativeCustomSurfaceSession(handle);
      if (customSurfaceAdapter !== undefined) {
        bindNativeCustomSurfaceSession(this, customSurfaceAdapter);
      }
      const customPaintAdapter = nativeCustomPaintSession(handle);
      if (customPaintAdapter !== undefined) {
        bindNativeCustomPaintSession(this, customPaintAdapter);
      }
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
      registerLoadedNativeSession(this);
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

/** Guard and isolate the mutable native custom PaintIR registry instance. */
export function loadedNativeCustomPaintRegistry(
  nativeRegistryConstructor: new () => unknown,
  artifactPath: string,
): new () => NativeCustomPaintRegistryHandle {
  const LoadedNativeCustomPaintRegistry = class LoadedNativeCustomPaintRegistry implements NativeCustomPaintRegistryHandle {
    readonly #handle: NativeCustomPaintRegistryHandle;

    constructor() {
      const value: unknown = new nativeRegistryConstructor();
      if (!isNativeCustomPaintRegistry(value)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the native custom PaintIR registry has an invalid shape",
          artifactPath,
        );
      }
      const receiverGuard = (receiver: unknown): void => {
        if (receiver !== this) {
          throw new TypeError(
            "native custom PaintIR registry method called with an invalid receiver",
          );
        }
      };
      this.#handle = freeze({
        instantiate: (request: NativeCustomPaintNodeRequest): unknown => {
          receiverGuard(this);
          return Reflect.apply(value.instantiate, value, [request]);
        },
        node: (request: NativeCustomPaintNodeRequest): unknown => {
          receiverGuard(this);
          return Reflect.apply(value.node, value, [request]);
        },
        register: (registration: NativeCustomPaintRegistrationInput): unknown => {
          receiverGuard(this);
          return Reflect.apply(value.register, value, [registration]);
        },
      });
      freeze(this);
    }

    register(registration: NativeCustomPaintRegistrationInput): unknown {
      return this.#handle.register(registration);
    }

    instantiate(request: NativeCustomPaintNodeRequest): unknown {
      return this.#handle.instantiate(request);
    }

    node(request: NativeCustomPaintNodeRequest): unknown {
      return this.#handle.node(request);
    }
  };
  freeze(LoadedNativeCustomPaintRegistry.prototype);
  freeze(LoadedNativeCustomPaintRegistry);
  return LoadedNativeCustomPaintRegistry;
}

/** Guard and isolate the mutable native declarative style registry instance. */
export function loadedNativeStyleRegistry(
  nativeRegistryConstructor: new () => unknown,
  artifactPath: string,
): new () => NativeStyleRegistryHandle {
  const LoadedNativeStyleRegistry = class LoadedNativeStyleRegistry implements NativeStyleRegistryHandle {
    readonly #handle: NativeStyleRegistryHandle;

    constructor() {
      const value: unknown = new nativeRegistryConstructor();
      if (!isNativeStyleRegistry(value)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the native StyleIR registry has an invalid shape",
          artifactPath,
        );
      }
      const receiverGuard = (receiver: unknown): void => {
        if (receiver !== this) {
          throw new TypeError("native StyleIR registry method called with an invalid receiver");
        }
      };
      const register = value.register;
      this.#handle = freeze({
        register: (registration: NativeStyleRegistryRegistrationInput): unknown => {
          receiverGuard(this);
          return Reflect.apply(register, value, [registration]);
        },
      });
      freeze(this);
    }

    register(registration: NativeStyleRegistryRegistrationInput): unknown {
      return this.#handle.register(registration);
    }
  };
  freeze(LoadedNativeStyleRegistry.prototype);
  freeze(LoadedNativeStyleRegistry);
  return LoadedNativeStyleRegistry;
}

export function loadedNativeStyleRegistryBinding(
  nativeRegistryConstructor: (new () => unknown) | undefined,
  artifactPath: string,
): { readonly NativeStyleRegistry?: new () => NativeStyleRegistryHandle } {
  return typeof nativeRegistryConstructor === "function"
    ? { NativeStyleRegistry: loadedNativeStyleRegistry(nativeRegistryConstructor, artifactPath) }
    : {};
}

function isNativeCustomPaintRegistry(value: unknown): value is NativeCustomPaintRegistryHandle {
  if (value === null || typeof value !== "object") return false;
  return (
    typeof nativeCustomPaintMethod(value, "register") === "function" &&
    typeof nativeCustomPaintMethod(value, "instantiate") === "function" &&
    typeof nativeCustomPaintMethod(value, "node") === "function"
  );
}

function isNativeStyleRegistry(value: unknown): value is NativeStyleRegistryHandle {
  if (value === null || typeof value !== "object") return false;
  return typeof nativeCustomPaintMethod(value, "register") === "function";
}

function nativeCustomPaintMethod(value: object, key: string): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) return "value" in descriptor ? descriptor.value : undefined;
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}
