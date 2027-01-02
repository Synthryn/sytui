import {
  freezeNativeArtifactValue,
  type NativeArtifactIdentity,
} from "./native-artifact-identity.ts";
import { bindingCandidate } from "./native-session-adapter.ts";
import { sealedExecutableFactory } from "./native-sealed-executable.ts";
import type { NativeBinding, NativeSessionOptions } from "./native-session-types.ts";
import {
  bindNativeCustomSurfaceSession,
  nativeCustomSurfaceSession,
} from "./native-custom-surface-private.ts";
import {
  installNativeLoadedSessionMethods,
  type NativeSessionReceiverGuard,
} from "./native-loaded-session.ts";
import { invalidNativeArtifact } from "./native-loader-error.ts";
import {
  nativeSessionHandle,
  registerLoadedNativeSession,
} from "./native-session-runtime-private.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";
import {
  isNativeStyleRegistry,
  type NativeStyleRegistryHandle,
  type NativeStyleRegistryRegistrationInput,
} from "./native-style-registry-private.ts";
import {
  isNativeMotionAuthoring,
  type NativeMotionAuthoringHandle,
} from "./native-motion-private.ts";
import { admitNativeMessages } from "./native-messages.ts";
import { nativeChildProcessProvider } from "./native-child-process.ts";
import { nativeMarkupProvider } from "./native-markup.ts";
import { nativeTextWrapProvider } from "./native-text-wrap.ts";
import { escapeTimeoutSetting, logSetting, rendererSetting } from "../env/env.ts";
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
    handle.dispose();
  });
  defineLoadedSessionMethod(target, "close", receiverGuard, () => {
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

    // The constructor installs these as immutable own properties; methods here would only be shadowed.
    declare readonly artifactIdentity?: NativeArtifactIdentity;
    declare readonly headless: boolean;
    declare readonly dispose: NativeSessionHandle["dispose"];
    declare readonly close: NativeSessionHandle["close"];
    declare readonly isDisposed: NativeSessionHandle["isDisposed"];
    declare readonly commit: NativeSessionHandle["commit"];
    declare readonly drainEvents: NativeSessionHandle["drainEvents"];
    declare readonly pendingEvents: NativeSessionHandle["pendingEvents"];
    declare readonly pendingReadyEvents: NonNullable<NativeSessionHandle["pendingReadyEvents"]>;
    declare readonly feedInput: NativeSessionHandle["feedInput"];
    declare readonly pendingInputDeadline?: NonNullable<
      NativeSessionHandle["pendingInputDeadline"]
    >;
    declare readonly advanceInput?: NonNullable<NativeSessionHandle["advanceInput"]>;
    declare readonly drainInputEvents: NativeSessionHandle["drainInputEvents"];
    declare readonly pendingInputEvents: NativeSessionHandle["pendingInputEvents"];
    declare readonly pendingReadyInputEvents: NonNullable<
      NativeSessionHandle["pendingReadyInputEvents"]
    >;
    declare readonly resize: NativeSessionHandle["resize"];
    declare readonly drainOutput: NativeSessionHandle["drainOutput"];
    declare readonly pendingOutput: NativeSessionHandle["pendingOutput"];
    declare readonly lastFrameRevision: NativeSessionHandle["lastFrameRevision"];
    declare readonly terminalObservation?: NonNullable<NativeSessionHandle["terminalObservation"]>;
    declare readonly bindHostRouteWitness?: NonNullable<
      NativeSessionHandle["bindHostRouteWitness"]
    >;
    declare readonly nativeVectorGraphicsEvidence?: NonNullable<
      NativeSessionHandle["nativeVectorGraphicsEvidence"]
    >;
    declare readonly inputCaretAt?: NonNullable<NativeSessionHandle["inputCaretAt"]>;
    declare readonly paintDetached?: NonNullable<NativeSessionHandle["paintDetached"]>;
    declare readonly selectStyleInspection?: NonNullable<
      NativeSessionHandle["selectStyleInspection"]
    >;
    declare readonly readStyleInspection?: NonNullable<NativeSessionHandle["readStyleInspection"]>;
    declare readonly enableFrameInspection?: NonNullable<
      NativeSessionHandle["enableFrameInspection"]
    >;
    declare readonly readFrameInspection?: NonNullable<NativeSessionHandle["readFrameInspection"]>;
    declare readonly setMouseModeLease?: NonNullable<NativeSessionHandle["setMouseModeLease"]>;
    declare readonly writeTerminalSequence?: NonNullable<
      NativeSessionHandle["writeTerminalSequence"]
    >;
    declare readonly setFooterRows?: NonNullable<NativeSessionHandle["setFooterRows"]>;
    declare readonly writeAbove?: NonNullable<NativeSessionHandle["writeAbove"]>;
    declare readonly wroteAbove?: NonNullable<NativeSessionHandle["wroteAbove"]>;
    declare readonly endFooterAnswers?: NonNullable<NativeSessionHandle["endFooterAnswers"]>;
    declare readonly rewriteAbove?: NonNullable<NativeSessionHandle["rewriteAbove"]>;
    declare readonly clearScrollback?: NonNullable<NativeSessionHandle["clearScrollback"]>;
    declare readonly suspendTerminal?: NonNullable<NativeSessionHandle["suspendTerminal"]>;
    declare readonly resumeTerminal?: NonNullable<NativeSessionHandle["resumeTerminal"]>;
    declare readonly replayTerminalModes?: NonNullable<NativeSessionHandle["replayTerminalModes"]>;
    declare readonly mouseModeRestoreStatus?: NonNullable<
      NativeSessionHandle["mouseModeRestoreStatus"]
    >;
    declare readonly lastFrameWarnings?: NonNullable<NativeSessionHandle["lastFrameWarnings"]>;
    declare readonly enableCompletionReceipts?: NonNullable<
      NativeSessionHandle["enableCompletionReceipts"]
    >;
    declare readonly completionReceipt?: NonNullable<NativeSessionHandle["completionReceipt"]>;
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
      defineProperty(this, "artifactIdentity", {
        configurable: false,
        enumerable: false,
        get(this: unknown): NativeArtifactIdentity | undefined {
          receiverGuard(this);
          return artifactIdentity;
        },
      });
      defineProperty(this, "headless", {
        configurable: false,
        enumerable: false,
        get(this: unknown): boolean {
          receiverGuard(this);
          return false;
        },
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

function loadedNativeStyleRegistry(
  nativeRegistryConstructor: new () => unknown,
  artifactPath: string,
): new () => NativeStyleRegistryHandle {
  const LoadedNativeStyleRegistry = class LoadedNativeStyleRegistry implements NativeStyleRegistryHandle {
    readonly #handle: NativeStyleRegistryHandle;

    constructor() {
      const value: unknown = new nativeRegistryConstructor();
      if (!isNativeStyleRegistry(value)) {
        throw invalidNativeArtifact(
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

function loadedNativeStyleRegistryBinding(
  nativeRegistryConstructor: (new () => unknown) | undefined,
  artifactPath: string,
): { readonly NativeStyleRegistry?: new () => NativeStyleRegistryHandle } {
  return typeof nativeRegistryConstructor === "function"
    ? {
        NativeStyleRegistry: loadedNativeStyleRegistry(nativeRegistryConstructor, artifactPath),
      }
    : {};
}

function loadedNativeMotionAuthoring(
  nativeConstructor: new () => unknown,
  artifactPath: string,
): new () => NativeMotionAuthoringHandle {
  const LoadedNativeMotionAuthoring = class LoadedNativeMotionAuthoring implements NativeMotionAuthoringHandle {
    readonly #handle: NativeMotionAuthoringHandle;
    readonly compile: NativeMotionAuthoringHandle["compile"];

    constructor() {
      const value: unknown = new nativeConstructor();
      if (!isNativeMotionAuthoring(value)) {
        throw invalidNativeArtifact(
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

function heldStderrProvider(candidate: {
  readonly holdStderr?: unknown;
  readonly releaseStderr?: unknown;
  readonly noteProgress?: unknown;
  readonly sessionChanges?: unknown;
}): Pick<NativeBinding, "heldStderr"> {
  const { holdStderr, releaseStderr, noteProgress, sessionChanges } = candidate;
  if (
    typeof holdStderr !== "function" ||
    typeof releaseStderr !== "function" ||
    typeof noteProgress !== "function" ||
    typeof sessionChanges !== "function"
  ) {
    return {};
  }
  return {
    heldStderr: {
      hold: (restore, draws) => Reflect.apply(holdStderr, undefined, [restore, draws]) === true,
      release: (unrestored): string | null => {
        const held: unknown = Reflect.apply(releaseStderr, undefined, [unrestored]);
        return typeof held === "string" ? held : null;
      },
      noteProgress: (remove) => void Reflect.apply(noteProgress, undefined, [remove]),
      changes: () => String(Reflect.apply(sessionChanges, undefined, [])),
    },
  };
}

function classCheckProvider(candidate: {
  readonly validatePrograms?: unknown;
}): Pick<NativeBinding, "validatePrograms"> {
  const { validatePrograms } = candidate;
  if (typeof validatePrograms !== "function") return {};
  return {
    validatePrograms: (packets) => {
      const buffers = packets.map((bytes) =>
        Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      );
      const found: unknown = Reflect.apply(validatePrograms, undefined, [buffers]);
      return (Array.isArray(found) ? found : []).map((entry: object) => ({
        candidate: String(Reflect.get(entry, "candidate")),
        code: String(Reflect.get(entry, "code")),
        reason: String(Reflect.get(entry, "reason")),
      }));
    },
  };
}

function markupProvider(
  candidate: {
    readonly markdownParse?: unknown;
    readonly highlightCode?: unknown;
    readonly diffText?: unknown;
    readonly imageError?: unknown;
  },
  artifactPath: string,
): Pick<NativeBinding, "markup"> {
  const { markdownParse, highlightCode, diffText, imageError } = candidate;
  if (
    typeof markdownParse !== "function" ||
    typeof highlightCode !== "function" ||
    typeof diffText !== "function"
  ) {
    return {};
  }
  return {
    markup: nativeMarkupProvider(
      {
        markdownParse: (request): unknown => Reflect.apply(markdownParse, undefined, [request]),
        highlightCode: (request): unknown => Reflect.apply(highlightCode, undefined, [request]),
        diffText: (request): unknown => Reflect.apply(diffText, undefined, [request]),
        ...(typeof imageError === "function"
          ? { imageError: (data): unknown => Reflect.apply(imageError, undefined, [data]) }
          : {}),
      },
      artifactPath,
    ),
  };
}

/** The process terminal's line mode and input, apart from any session. */
function consoleProvider(
  candidate: NonNullable<ReturnType<typeof bindingCandidate>>,
): Pick<NativeBinding, "restoreConsole" | "reclaimConsole" | "setConsoleRaw" | "takeUnreadInput"> {
  const nativeRestoreConsole = candidate.restoreConsole;
  const nativeReclaimConsole = candidate.reclaimConsole;
  const nativeTakeUnreadInput = candidate.takeUnreadInput;
  const nativeSetConsoleRaw = candidate.setConsoleRaw;
  return {
    ...(typeof nativeSetConsoleRaw === "function"
      ? {
          setConsoleRaw: (raw: boolean): boolean =>
            Reflect.apply(nativeSetConsoleRaw, undefined, [raw]) === true,
        }
      : {}),
    ...(typeof nativeRestoreConsole === "function"
      ? {
          restoreConsole: (): void => {
            Reflect.apply(nativeRestoreConsole, undefined, []);
          },
        }
      : {}),
    ...(typeof nativeReclaimConsole === "function"
      ? {
          reclaimConsole: (): boolean =>
            Reflect.apply(nativeReclaimConsole, undefined, []) === true,
        }
      : {}),
    ...(typeof nativeTakeUnreadInput === "function"
      ? {
          takeUnreadInput: (): Uint8Array => {
            const unread = Reflect.apply(nativeTakeUnreadInput, undefined, []);
            return unread instanceof Uint8Array ? unread : new Uint8Array();
          },
        }
      : {}),
  };
}

export function asNativeBinding(
  value: unknown,
  artifactPath: string,
  artifactIdentity?: NativeArtifactIdentity,
): NativeBinding {
  const candidate = bindingCandidate(value);
  if (candidate === null) {
    throw invalidNativeArtifact(
      "the artifact did not expose create and NativeSession Node-API exports",
      artifactPath,
    );
  }
  const create = candidate.create;
  const nativeSessionConstructor = candidate.NativeSession;
  const nativeMotionAuthoringConstructor =
    candidate.NativeMotionAuthoring ?? candidate.MotionAuthoring;
  const nativeWrapWindow = candidate.wrapWindow;
  const nativeWrapRowCount = candidate.wrapRowCount;
  const nativeChildPty = candidate.NativeChildPty;
  const nativeMessages = candidate.nativeMessages;
  if (typeof nativeMessages !== "function") {
    throw invalidNativeArtifact("the artifact did not expose native messages", artifactPath);
  }
  const messages = admitNativeMessages(Reflect.apply(nativeMessages, undefined, []), artifactPath);
  let binding: NativeBinding | undefined;
  const receiverGuard: NativeSessionReceiverGuard = (receiver: unknown): void => {
    if (receiver !== binding) {
      throw new TypeError("native binding method called with an invalid receiver");
    }
  };
  const createdBinding: NativeBinding = {
    messages,
    NativeSession: loadedNativeSession(nativeSessionConstructor, artifactPath, artifactIdentity),
    ...(typeof candidate.NativeInputParser === "function"
      ? { NativeInputParser: candidate.NativeInputParser }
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
    ...heldStderrProvider(candidate),
    ...consoleProvider(candidate),
    ...(typeof nativeWrapWindow === "function" && typeof nativeWrapRowCount === "function"
      ? {
          textWrap: nativeTextWrapProvider(
            {
              wrapWindow: (request) => Reflect.apply(nativeWrapWindow, undefined, [request]),
              wrapRowCount: (request) => Reflect.apply(nativeWrapRowCount, undefined, [request]),
            },
            artifactPath,
          ),
        }
      : {}),
    ...markupProvider(candidate, artifactPath),
    ...classCheckProvider(candidate),
    ...(typeof nativeChildPty === "function"
      ? {
          childProcess: nativeChildProcessProvider(nativeChildPty, artifactPath),
        }
      : {}),
    create(this: unknown, options?: NativeSessionOptions): NativeSessionHandle {
      receiverGuard(this);
      const timeoutMs = options?.standaloneEscapeTimeoutMs;
      if (
        timeoutMs !== undefined &&
        (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 0xffff_ffff)
      ) {
        throw new RangeError("standaloneEscapeTimeoutMs must be a positive uint32");
      }
      // A headless session draws for a terminal the setting may know nothing of.
      const renderer =
        options?.renderer ?? (options?.headless === true ? undefined : rendererSetting());
      const log = options?.log ?? logSetting();
      const escapeTimeout = timeoutMs ?? escapeTimeoutSetting();
      const nativeOptions: NativeSessionOptions = {
        ...options,
        ...(renderer === undefined ? {} : { renderer }),
        ...(log === undefined ? {} : { log }),
        ...(escapeTimeout === undefined ? {} : { standaloneEscapeTimeoutMs: escapeTimeout }),
      };
      return nativeSessionHandle(
        create.call(null, nativeOptions),
        artifactPath,
        artifactIdentity,
        options?.headless,
      );
    },
    ...sealedExecutableFactory(candidate, artifactPath, receiverGuard, invalidNativeArtifact),
  };
  binding = freezeNativeArtifactValue(createdBinding, artifactIdentity, receiverGuard);
  return binding;
}
