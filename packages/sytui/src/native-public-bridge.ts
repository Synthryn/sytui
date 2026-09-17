import {
  createNativeSession,
  isLoadedNativeSession,
  type NativeSessionHandle,
  type NativeSessionOwnership,
  type NativeCapabilitySnapshot,
  type NativeOutputProfile,
  type NativeTerminalObservation,
  type NativeTerminalModes,
  type NodeTerminalApp,
  type NodeTerminalOutputOwnership,
  type TerminalDimensions,
} from "@sytui/host-node";
import {
  attachNativeFacade,
  createNativeFacadeBridge,
  type NativeFacadeBridge,
  type trackNativeRoot,
} from "./native-facade.ts";
import type * as PublicTypes from "./public-types.ts";
import type { SytuiApp } from "./facade-types.ts";
import { SytuiAppError } from "./errors.ts";
import type { TextSelectionController } from "@sytui/controllers";

const PUBLIC_NATIVE_SESSION_CONFIGURATIONS = new WeakSet<object>();

export interface PublicNativeSessionConfiguration {
  readonly sessionFactory: () => NativeSessionHandle;
  readonly sessionOwnership: NativeSessionOwnership;
  readonly terminalOwnership: NodeTerminalOutputOwnership;
  readonly observation?: NativeTerminalObservation;
  readonly disposeIfUnstarted?: () => void;
}

function ownedConfiguration(
  configuration: PublicNativeSessionConfiguration,
): PublicNativeSessionConfiguration {
  const frozen = Object.freeze(configuration);
  PUBLIC_NATIVE_SESSION_CONFIGURATIONS.add(frozen);
  return frozen;
}

export function publicNativeTerminalOwnership(injection: unknown): NodeTerminalOutputOwnership {
  if (injection === undefined) return "host";
  if (!isNativeSessionFactory(injection)) {
    if (isHeadlessProvenance(injection)) {
      throw invalidNativeSession(
        "the injected native session is headless and cannot own physical terminal output",
      );
    }
    if (isLoadedNativeSession(injection)) validateNativeSession(injection);
  }
  return "native";
}

/** Resolve one bounded native-session boundary for a public app. */
export function resolvePublicNativeSession(injection: unknown): PublicNativeSessionConfiguration {
  if (isPublicNativeSessionConfiguration(injection)) return injection;
  if (injection === undefined) {
    return ownedConfiguration({
      sessionFactory: () => createNativeSession({ headless: true }),
      sessionOwnership: "app" as const,
      terminalOwnership: "host" as const,
    });
  }
  if (!isNativeSessionFactory(injection)) {
    validateNativeSession(injection);
    const observation = nativeObservation(injection);
    return ownedConfiguration({
      sessionFactory: () => injection,
      sessionOwnership: "caller" as const,
      terminalOwnership: "native" as const,
      observation,
    });
  }
  let created = false;
  return ownedConfiguration({
    sessionFactory: (): NativeSessionHandle => {
      if (created) {
        throw new SytuiAppError({
          code: "SYTUI_APP_INVALID_STATE",
          message: "native session factory was invoked more than once",
          remedy: "provide one native session factory per application instance",
        });
      }
      created = true;
      const session = injection();
      try {
        validateNativeSession(session);
      } catch (cause: unknown) {
        disposeInvalidNativeSession(session);
        throw cause;
      }
      return session;
    },
    sessionOwnership: "app" as const,
    terminalOwnership: "native" as const,
  });
}

/** Prepare an app-owned physical session before the host compiles its first style. */
export function preparePublicNativeSession(
  configuration: PublicNativeSessionConfiguration,
): PublicNativeSessionConfiguration {
  if (
    configuration.terminalOwnership !== "native" ||
    configuration.sessionOwnership !== "app" ||
    configuration.observation !== undefined
  ) {
    return configuration;
  }
  const session = configuration.sessionFactory();
  let observation: NativeTerminalObservation;
  try {
    observation = nativeObservation(session);
  } catch (cause: unknown) {
    disposeInvalidNativeSession(session);
    throw cause;
  }
  let handedOff = false;
  let disposed = false;
  const prepared = ownedConfiguration({
    ...configuration,
    sessionFactory: () => {
      handedOff = true;
      return session;
    },
    observation,
    disposeIfUnstarted: () => {
      if (handedOff || disposed) return;
      session.dispose();
      disposed = true;
    },
  });
  return prepared;
}

function nativeObservation(session: NativeSessionHandle): NativeTerminalObservation {
  const observation = session.terminalObservation;
  if (observation === undefined) {
    return Object.freeze({
      route: "native",
      columns: 0,
      rows: 0,
      colorDepth: null,
      inputIsTerminal: true,
      outputIsTerminal: true,
      headless: false,
    });
  }
  const value = observation.call(session);
  if (value === null) {
    throw invalidNativeSession("native terminal observation was unavailable");
  }
  return Object.freeze(value);
}

function isPublicNativeSessionConfiguration(
  value: unknown,
): value is PublicNativeSessionConfiguration {
  return value !== null && typeof value === "object"
    ? PUBLIC_NATIVE_SESSION_CONFIGURATIONS.has(value)
    : false;
}

function validateNativeSession(value: unknown): asserts value is NativeSessionHandle {
  if (!isLoadedNativeSession(value)) {
    throw invalidNativeSession("the injected value is not a loaded native session");
  }
  if (value.headless !== false) {
    throw invalidNativeSession(
      "the injected native session is headless and cannot own physical terminal output",
    );
  }
  if (
    typeof value.lastAppliedCommit !== "function" ||
    typeof value.peekOutputWithProvenance !== "function" ||
    typeof value.drainOutputWithProvenance !== "function"
  ) {
    throw invalidNativeSession("the injected native session lacks framed output support");
  }
  try {
    if (value.isDisposed()) {
      throw invalidNativeSession("the injected native session is already disposed");
    }
  } catch (cause: unknown) {
    if (cause instanceof SytuiAppError) throw cause;
    throw invalidNativeSession("the injected native session disposal state was unreadable");
  }
}

function disposeInvalidNativeSession(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  try {
    if (
      "isDisposed" in value &&
      isNativeNoArgMethod(value.isDisposed) &&
      value.isDisposed.call(value) === true
    ) {
      return;
    }
    if ("dispose" in value && isNativeNoArgMethod(value.dispose)) value.dispose.call(value);
  } catch {
    // The original injection error remains the public failure.
  }
}

type NativeNoArgMethod = (this: object) => unknown;

function isNativeNoArgMethod(value: unknown): value is NativeNoArgMethod {
  return typeof value === "function";
}

function isNativeSessionFactory(value: unknown): value is () => unknown {
  return typeof value === "function";
}

function isHeadlessProvenance(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  try {
    return Reflect.get(value, "headless") === true;
  } catch {
    return false;
  }
}

function invalidNativeSession(reason: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INVALID_STATE",
    message: "native session injection was rejected",
    remedy: "provide a live physical native session with framed output support",
    cause: reason,
  });
}

export function createPublicNativeBridge<State>(
  source: PublicTypes.AppSource<State>,
  dimensions: TerminalDimensions,
  trackedRoot: ReturnType<typeof trackNativeRoot>,
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  suppressNativeResize: (operation: () => Promise<void>) => Promise<void>,
  consumeInterrupts: boolean,
  theme: PublicTypes.SytuiTheme | undefined,
  styleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined,
  nativeSession: PublicNativeSessionConfiguration,
  textSelection?: TextSelectionController,
): NativeFacadeBridge<State> {
  const nativeBridge = createNativeFacadeBridge({
    source,
    viewport: dimensions,
    rootProvider: trackedRoot.rootProvider,
    rootCommitSource: trackedRoot,
    interaction: assembled.interaction,
    routeGeneration: assembled.session.snapshot.routeGeneration,
    sessionFactory: nativeSession.sessionFactory,
    sessionOwnership: nativeSession.sessionOwnership,
    nativeOutputOwnership: nativeSession.terminalOwnership,
    profile: nativeOutputProfile(nativeSession.observation, assembled.selection.profile),
    capabilitySnapshot: () =>
      assembled.capabilities.snapshot.capabilities satisfies NativeCapabilitySnapshot,
    modes: assembled.selection.modes satisfies NativeTerminalModes,
    ...(textSelection === undefined
      ? {}
      : {
          selection: () => textSelection.snapshot.selection ?? undefined,
          selectionFrame: (frame) => textSelection.setFrame(frame),
        }),
    consumeInterrupts,
    inputIngressHost: assembled.host,
    suppressNativeResize,
    renderDimensions: () => {
      const renderedDimensions = sessionRenderDimensions(assembled.session.snapshot);
      return renderedDimensions ?? assembled.interaction.snapshot.viewport ?? dimensions;
    },
    ...(theme === undefined ? {} : { theme }),
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
    nativeOutputAuthority: true,
    ...(nativeSession.terminalOwnership === "host"
      ? {
          onOutput: (bytes: Uint8Array, watermark) =>
            assembled.host.writeNativeOutput(bytes, watermark),
        }
      : {}),
    onNativeRootPrepared: assembled.host.stageNativeOutputCorrelation,
    onNativeRootAborted: assembled.host.cancelNativeOutputCorrelation,
    onNativeOutputReady: () => assembled.host.markNativeOutputReady(),
    onNativeOutputCorrelation: assembled.host.bindNativeOutputCorrelation,
    onNativeOutputComplete: (watermark) => assembled.host.acknowledgeNativeOutput(watermark),
    onError: (error) => assembled.host.rejectNativeOutputAuthority(error),
  });
  assembled.host.enableNativeOutputAuthority();
  assembled.host.deferNativeOutputBarriers();
  assembled.host.attachNativeOutputAuthority(() => nativeBridge.start());
  return (
    assembled.app.setBeforeHostClose(async () => {
      nativeSession.disposeIfUnstarted?.();
      // Native disposal failures are included in the attached facade's close
      // report; they must not prevent the physical host from detaching its
      // host stream listeners and host-owned flow state; native mode restoration
      // follows session ownership (app-owned sessions are disposed here,
      // borrowed sessions remain the caller's responsibility).
      try {
        await nativeBridge.dispose();
      } catch (cause: unknown) {
        // The bridge retains a disposal failure for the outer lifecycle
        // boundary. Re-throw unexpected failures so this hook never hides a
        // failure that cannot be represented in that boundary.
        if (nativeBridge.lastError === null) throw cause;
      }
    }),
    nativeBridge
  );
}

function nativeOutputProfile(
  observation: NativeTerminalObservation | undefined,
  profile: NativeOutputProfile,
): NativeOutputProfile {
  if (
    observation?.headless !== false ||
    !observation.outputIsTerminal ||
    profile.kind !== "plain"
  ) {
    return profile;
  }
  if (observation.colorDepth === null || observation.colorDepth === "monochrome") {
    return { kind: "plain" };
  }
  return { kind: "ansi", colorDepth: observation.colorDepth };
}

function sessionRenderDimensions(
  snapshot: unknown,
): Readonly<{ readonly columns: number; readonly rows: number }> | null {
  if (snapshot === null || typeof snapshot !== "object") return null;
  try {
    const geometry = Reflect.get(snapshot, "geometry") as unknown;
    if (geometry === null || typeof geometry !== "object") return null;
    const columns = Reflect.get(geometry, "renderWidth") as unknown;
    const rows = Reflect.get(geometry, "renderHeight") as unknown;
    if (
      typeof columns !== "number" ||
      !Number.isSafeInteger(columns) ||
      columns <= 0 ||
      typeof rows !== "number" ||
      !Number.isSafeInteger(rows) ||
      rows <= 0
    ) {
      return null;
    }
    return Object.freeze({ columns, rows });
  } catch {
    return null;
  }
}

export interface PublicNativeAppOptions<State> {
  readonly assembled: NodeTerminalApp<State, PublicTypes.UIElement>;
  readonly consumeInterrupts: boolean;
  readonly dimensions: TerminalDimensions;
  readonly interaction: SytuiApp<State>;
  readonly nativeSession: unknown;
  readonly styleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined;
  readonly source: PublicTypes.AppSource<State>;
  readonly suppressNativeResize: (operation: () => Promise<void>) => Promise<void>;
  readonly theme: PublicTypes.SytuiTheme | undefined;
  readonly trackedRoot: ReturnType<typeof trackNativeRoot>;
  readonly textSelection?: TextSelectionController;
}

export function attachPublicNativeApp<State>(options: PublicNativeAppOptions<State>): Readonly<{
  readonly app: SytuiApp<State>;
  readonly resize: (columns: number, rows: number) => void;
}> {
  const bridge = createPublicNativeBridge(
    options.source,
    options.dimensions,
    options.trackedRoot,
    options.assembled,
    options.suppressNativeResize,
    options.consumeInterrupts,
    options.theme,
    options.styleEnvironment,
    resolvePublicNativeSession(options.nativeSession),
    options.textSelection,
  );
  return Object.freeze({
    app: attachNativeFacade(options.interaction, bridge),
    resize: (columns: number, rows: number): void => bridge.resize(columns, rows),
  });
}
