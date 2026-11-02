import {
  freezeNativeArtifactValue,
  type NativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import { bindingCandidate } from "./native-session-adapter.ts";
import { sealedExecutableFactory } from "./native-sealed-executable.ts";
import { styleBundleValidator } from "./native-style-bundle.ts";
import type { NativeBinding, NativeSessionOptions } from "./native-session-types.ts";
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
  bindNativePixelSurfaceAdapter,
  nativePixelSurfaceAdapter,
  recoverNativePixelSurfaceSession,
} from "./native-pixel-surface-private.ts";
import { invalidNativeArtifact, NativeLoaderError } from "./native-loader-error.ts";
import {
  nativeSessionHandle,
  registerLoadedNativeSession,
} from "./native-session-runtime-private.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";
import type {
  NativeStyleRegistryHandle,
  NativeStyleRegistryRegistrationInput,
} from "./native-style-registry-private.ts";
import {
  isNativeMotionAuthoring,
  type NativeMotionAuthoringHandle,
} from "./native-motion-private.ts";
import { loadedNativeEntryRemoval, loadedNativeRetirement } from "./native-retirement.ts";
import type {
  NativeEntryRemovalRequest,
  NativeRetirementRequest,
  NativeRetirementResult,
} from "./native-retirement-types.ts";
import {
  loadedNativeCleanupJournal,
  loadedNativeScavengeCursorCleanupJournal,
} from "./native-cleanup-journal.ts";
import type {
  NativeCleanupJournalHandle,
  NativeCleanupJournalConstructor,
  NativeScavengeCursorJournalLocation,
} from "./native-cleanup-journal-types.ts";
type NativeSessionConstructor = new () => unknown;

const defineProperty = Object.defineProperty;
const freeze = Object.freeze;
const apply = Reflect.apply;

type LoadedSessionOperation = (...args: readonly never[]) => unknown;

const LOADED_SESSION_METHODS = Object.freeze([
  "dispose",
  "close",
  "isDisposed",
  "commit",
  "drainEvents",
  "pendingEvents",
  "pendingReadyEvents",
  "feedInput",
  "drainInputEvents",
  "pendingInputEvents",
  "pendingReadyInputEvents",
  "resize",
  "drainOutput",
  "pendingOutput",
  "lastFrameRevision",
  "diagnostics",
  "setWakeHandler",
  "wakeCount",
] as const);

function invalidLoadedSessionReceiver(): never {
  throw new TypeError("native session method called with an invalid receiver");
}

function installLoadedSessionPrototypeGuards(prototype: object): void {
  for (const name of LOADED_SESSION_METHODS) {
    defineProperty(prototype, name, {
      configurable: false,
      enumerable: false,
      value: invalidLoadedSessionReceiver,
      writable: false,
    });
  }
  defineProperty(prototype, "artifactIdentity", {
    configurable: false,
    enumerable: false,
    get: invalidLoadedSessionReceiver,
    set: undefined,
  });
}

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
  defineLoadedSessionMethod(target, "dispose", receiverGuard, () => {
    recoverNativePixelSurfaceSession(target);
    handle.dispose();
  });
  defineLoadedSessionMethod(target, "close", receiverGuard, () => {
    recoverNativePixelSurfaceSession(target);
    handle.close();
  });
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

    // The immutable own properties installed below are the runtime adapter.
    // Keep only declarations here so the class does not carry a second,
    // shadowed implementation of every session operation.
    declare readonly artifactIdentity: NativeArtifactIdentity | undefined;
    declare readonly headless: boolean;
    declare readonly dispose: NativeSessionHandle["dispose"];
    declare readonly close: NativeSessionHandle["close"];
    declare readonly isDisposed: NativeSessionHandle["isDisposed"];
    declare readonly commit: NativeSessionHandle["commit"];
    declare readonly drainEvents: NativeSessionHandle["drainEvents"];
    declare readonly pendingEvents: NativeSessionHandle["pendingEvents"];
    declare readonly pendingReadyEvents: NonNullable<NativeSessionHandle["pendingReadyEvents"]>;
    declare readonly feedInput: NativeSessionHandle["feedInput"];
    declare readonly pendingInputDeadline?: NativeSessionHandle["pendingInputDeadline"];
    declare readonly advanceInput?: NativeSessionHandle["advanceInput"];
    declare readonly drainInputEvents: NativeSessionHandle["drainInputEvents"];
    declare readonly pendingInputEvents: NativeSessionHandle["pendingInputEvents"];
    declare readonly pendingReadyInputEvents: NonNullable<
      NativeSessionHandle["pendingReadyInputEvents"]
    >;
    declare readonly resize: NativeSessionHandle["resize"];
    declare readonly drainOutput: NativeSessionHandle["drainOutput"];
    declare readonly pendingOutput: NativeSessionHandle["pendingOutput"];
    declare readonly lastFrameRevision: NativeSessionHandle["lastFrameRevision"];
    declare readonly terminalObservation?: NativeSessionHandle["terminalObservation"];
    declare readonly bindHostRouteWitness?: NativeSessionHandle["bindHostRouteWitness"];
    declare readonly nativeVectorGraphicsEvidence?: NativeSessionHandle["nativeVectorGraphicsEvidence"];
    declare readonly inputCaretAt?: NativeSessionHandle["inputCaretAt"];
    declare readonly setMouseModeLease?: NativeSessionHandle["setMouseModeLease"];
    declare readonly writeClipboardText?: NativeSessionHandle["writeClipboardText"];
    declare readonly mouseModeRestoreStatus?: NativeSessionHandle["mouseModeRestoreStatus"];
    declare readonly diagnostics: NativeSessionHandle["diagnostics"];
    declare readonly setWakeHandler: NativeSessionHandle["setWakeHandler"];
    declare readonly wakeCount: NativeSessionHandle["wakeCount"];

    constructor() {
      this.#handle = nativeSessionHandle(
        new nativeSessionConstructor(),
        artifactPath,
        artifactIdentity,
        false,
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
      const pixelSurfaceAdapter = nativePixelSurfaceAdapter(handle);
      if (pixelSurfaceAdapter !== undefined) {
        bindNativePixelSurfaceAdapter(this, pixelSurfaceAdapter);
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
      defineProperty(this, "headless", {
        configurable: false,
        enumerable: false,
        get(this: unknown): boolean {
          receiverGuard(this);
          return false;
        },
        set: undefined,
      });
      installLoadedSessionDelegates(this, handle, receiverGuard);
      installNativeLoadedSessionMethods(this, this.#handle, receiverGuard);
      registerLoadedNativeSession(this);
      freeze(this);
    }
  };
  installLoadedSessionPrototypeGuards(LoadedNativeSession.prototype);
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

export function loadedNativeRetirementBinding(
  nativeRetireEntry: ((...args: readonly unknown[]) => unknown) | undefined,
  artifactPath: string,
): {
  readonly retireEntry?: (request: NativeRetirementRequest) => NativeRetirementResult;
} {
  return nativeRetireEntry === undefined
    ? {}
    : { retireEntry: loadedNativeRetirement(nativeRetireEntry, artifactPath) };
}

export function loadedNativeEntryRemovalBinding(
  nativeRemoveEntry: ((...args: readonly unknown[]) => unknown) | undefined,
  artifactPath: string,
): {
  readonly removeEntry?: (request: NativeEntryRemovalRequest) => NativeRetirementResult;
} {
  return nativeRemoveEntry === undefined
    ? {}
    : { removeEntry: loadedNativeEntryRemoval(nativeRemoveEntry, artifactPath) };
}

export function loadedNativeCleanupJournalBinding(
  NativeTransaction: NativeCleanupJournalConstructor | undefined,
  artifactPath: string,
  cursorRetirementAvailable = false,
): {
  readonly createCleanupJournal?: () => NativeCleanupJournalHandle;
  readonly createScavengeCursorCleanupJournal?: (
    location: NativeScavengeCursorJournalLocation,
  ) => NativeCleanupJournalHandle;
} {
  if (NativeTransaction === undefined) return {};
  const cursorFactory = NativeTransaction.forScavengeCursor;
  return {
    createCleanupJournal: loadedNativeCleanupJournal(NativeTransaction, artifactPath),
    ...(cursorRetirementAvailable && typeof cursorFactory === "function"
      ? {
          createScavengeCursorCleanupJournal: loadedNativeScavengeCursorCleanupJournal(
            (device, inode) => cursorFactory.call(NativeTransaction, device, inode),
            artifactPath,
          ),
        }
      : {}),
  };
}

/** Guard and isolate the stateless native motion authoring handle. */
export function loadedNativeMotionAuthoring(
  nativeConstructor: new () => unknown,
  artifactPath: string,
): new () => NativeMotionAuthoringHandle {
  const LoadedNativeMotionAuthoring = class LoadedNativeMotionAuthoring implements NativeMotionAuthoringHandle {
    readonly #handle: NativeMotionAuthoringHandle;
    readonly compile: NativeMotionAuthoringHandle["compile"];

    constructor() {
      const value: unknown = new nativeConstructor();
      if (!isNativeMotionAuthoring(value)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          "the native motion authoring handle has an invalid shape",
          artifactPath,
        );
      }
      const receiverGuard = (receiver: unknown): void => {
        if (receiver !== this) {
          throw new TypeError("native motion authoring method called with an invalid receiver");
        }
      };
      const compile = value.compile;
      this.#handle = Object.freeze({
        compile: (...args: readonly unknown[]): unknown => {
          receiverGuard(this);
          return Reflect.apply(compile, value, args);
        },
      });
      this.compile = (...args: readonly unknown[]): unknown => {
        receiverGuard(this);
        return this.#handle.compile(...args);
      };
      Object.freeze(this);
    }
  };
  Object.freeze(LoadedNativeMotionAuthoring.prototype);
  Object.freeze(LoadedNativeMotionAuthoring);
  return LoadedNativeMotionAuthoring;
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

export function asNativeBinding(
  value: unknown,
  artifactPath: string,
  artifactIdentity?: NativeArtifactIdentity,
): NativeBinding {
  const candidate = bindingCandidate(value);
  if (candidate === null) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact did not expose create and NativeSession Node-API exports",
      artifactPath,
    );
  }
  const create = candidate.create;
  const nativeSessionConstructor = candidate.NativeSession;
  const nativeCustomPaintRegistryConstructor =
    candidate.NativeCustomPaintRegistry ?? candidate.CustomPaintRegistry;
  const nativeMotionAuthoringConstructor =
    candidate.NativeMotionAuthoring ?? candidate.MotionAuthoring;
  const nativeRetireEntry = candidate.retire_entry ?? candidate.retireEntry;
  let binding: NativeBinding | undefined;
  const receiverGuard: NativeSessionReceiverGuard = (receiver: unknown): void => {
    if (receiver !== binding) {
      throw new TypeError("native binding method called with an invalid receiver");
    }
  };
  const createdBinding: NativeBinding = {
    NativeSession: loadedNativeSession(nativeSessionConstructor, artifactPath, artifactIdentity),
    ...(typeof nativeCustomPaintRegistryConstructor === "function"
      ? {
          NativeCustomPaintRegistry: loadedNativeCustomPaintRegistry(
            nativeCustomPaintRegistryConstructor,
            artifactPath,
          ),
        }
      : {}),
    ...loadedNativeStyleRegistryBinding(
      candidate.NativeStyleRegistry ?? candidate.StyleRegistry,
      artifactPath,
    ),
    ...(typeof nativeMotionAuthoringConstructor === "function"
      ? {
          NativeMotionAuthoring: loadedNativeMotionAuthoring(
            nativeMotionAuthoringConstructor,
            artifactPath,
          ),
        }
      : {}),
    ...loadedNativeRetirementBinding(
      typeof nativeRetireEntry === "function" ? nativeRetireEntry : undefined,
      artifactPath,
    ),
    ...loadedNativeCleanupJournalBinding(
      typeof candidate.NativeCleanupJournalTransaction === "function"
        ? candidate.NativeCleanupJournalTransaction
        : undefined,
      artifactPath,
      typeof nativeRetireEntry === "function",
    ),
    create(this: unknown, options?: NativeSessionOptions): NativeSessionHandle {
      receiverGuard(this);
      const timeoutMs = options?.standaloneEscapeTimeoutMs;
      if (
        timeoutMs !== undefined &&
        (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 0xffff_ffff)
      ) {
        throw new RangeError("standaloneEscapeTimeoutMs must be a positive uint32");
      }
      return nativeSessionHandle(
        create.call(null, options),
        artifactPath,
        artifactIdentity,
        options?.headless,
      );
    },
    ...styleBundleValidator(candidate, artifactPath, receiverGuard, invalidNativeArtifact),
    ...sealedExecutableFactory(candidate, artifactPath, receiverGuard, invalidNativeArtifact),
  };
  binding = freezeNativeArtifactValue(createdBinding, artifactIdentity, receiverGuard);
  return binding;
}
