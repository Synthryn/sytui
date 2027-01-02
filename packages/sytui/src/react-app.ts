import { observeRejection } from "./runtime/promise-observation.ts";
import { randomUUID } from "node:crypto";
import { createElement, type ReactNode } from "react";
import type { AppServices, ReactRootCommittedObserver } from "./react/index.ts";
import { createAppServices } from "./app-services.ts";
import { InlineBridge } from "./inline-bridge.ts";
import { I18nProvider } from "./components/shared/i18n.ts";
import { createSourceApp } from "./host-app.ts";
import { runSourceApp } from "./host-run.ts";
import { rememberDigestsIn } from "./host/native-digest-memo.ts";
import { terminalVariables } from "./host/process-terminal.ts";
import type { NativeSettings, SourceAppOptions } from "./host-source.ts";
import { createDirectAppAssembly } from "./direct-app-assembly.ts";
import type { SpacingDensity } from "./theme-provider/index.ts";
import type { AppTailwindOptions } from "./tailwind/compiler.ts";
import { resolveProfile } from "./profile/index.ts";
import type { SytuiApp, SytuiAppOptions, SytuiRunReceipt } from "./facade-types.ts";
import type { SytuiConfig, SytuiResolvedConfig } from "./config/types.ts";
import { discoverConfigFile, loadConfigFile } from "./config/load.ts";
import { configFromEnvironment, localeFromSystem, resolveConfig } from "./config/resolve.ts";
import { configError, validateConfigArgument } from "./config/validate.ts";
import {
  consoleSetting,
  publishAppLog,
  processEnvironment,
  processWideSettings,
  profileSetting,
  type Environment,
  logSetting,
} from "./env/env.ts";
import type { AppConsole } from "./console/port.ts";
import { environmentSwitch } from "./env/preferences.ts";
import { copiesOnSelect, installCopyOnSelect } from "./terminal-services/copy-on-select.ts";
import { detectTerminalEnvironment } from "./terminal-services/environment.ts";
import { hyperlinksEnabled, withHyperlinks } from "./terminal-services/hyperlinks.ts";
import { linearOptions } from "./linear-output.ts";
import { mergeStyleEnvironments } from "./mouse-capture.ts";
import { textSizingEnabled, withTextSizing } from "./terminal-services/text-sizing.ts";
import { reportHandlerFailure, reportRunFailure } from "./run-failure.ts";
import { checkRequestedLog } from "./core/logging.ts";
import { SytuiAppError, type SytuiAppErrorOptions } from "./errors.ts";

/** Options for `run`: the application options plus every `SytuiConfig` setting. */
export interface RunOptions extends SytuiAppOptions, SytuiConfig {
  /** Identifies this app among those running in the process (logs, tooling). Default: generated. */
  readonly id?: string;
  /** Observe each committed frame before the host lowers it. */
  readonly onCommitted?: ReactRootCommittedObserver;
  /**
   * The application's own Tailwind `@theme` and `@custom-variant` entries, added to the default
   * theme, and `preflight`.
   */
  readonly tailwind?: AppTailwindOptions;
  /**
   * File where the verified digests of the native package files are remembered, so a repeat start
   * does not hash the native binary again while it is unchanged. See `NativeLoaderOptions.trustCache`.
   */
  readonly nativeTrustCache?: string;
  /**
   * Draw `textScale={2}` text at twice the size with Kitty's text sizing protocol (OSC 66).
   * Takes effect only in Kitty outside a multiplexer or Mosh; elsewhere, and by default, such
   * text is drawn at the normal size.
   */
  readonly textSizing?: boolean;
  /**
   * For terminal screen readers: draw nothing, and write one plain line when focus moves or a
   * control's state changes, and one for each new text of a live region. Keys work as usual.
   * `SYTUI_LINEAR=1` (or `true`) turns it on when the option is absent.
   */
  readonly linear?: boolean;
  /**
   * How padding, margin and gap round a part of a cell, default `up`. Sizes and borders are not
   * affected. A subtree overrides it with the `--density` variable of a `ThemeProvider`.
   */
  readonly density?: SpacingDensity;
  /**
   * Told of every error an event handler (a click or key handler and the like) throws or rejects
   * with. The error is also logged, and the app keeps running.
   */
  readonly onError?: (error: unknown) => void;
  /** `true` lets a handler error end the app, as an unhandled error does. */
  readonly strictHandlers?: boolean;
}

/** Every option `run()` reads; the type check keeps the list complete. */
const RUN_OPTION_NAMES: Readonly<Record<keyof RunOptions, true>> = {
  actionPolicy: true,
  actions: true,
  advanced: true,
  colorDepth: true,
  colorScheme: true,
  copyHosts: true,
  copyOnSelect: true,
  density: true,
  frameBudgetMs: true,
  hyperlinks: true,
  id: true,
  inputBinding: true,
  inputBindings: true,
  interactionOptions: true,
  keymap: true,
  keymapOptions: true,
  linear: true,
  layout: true,
  locale: true,
  logging: true,
  mouse: true,
  nativeTrustCache: true,
  notifications: true,
  bell: true,
  openLinks: true,
  onCommitted: true,
  onError: true,
  onFrameAccessibility: true,
  onRenderFeedbackLoop: true,
  profile: true,
  render: true,
  renderer: true,
  strictHandlers: true,
  strictUtilities: true,
  styleEnvironment: true,
  tailwind: true,
  text: true,
  textSelection: true,
  textSizing: true,
  theme: true,
};

/** The running application, returned synchronously by `run`. */
export interface SytuiHandle {
  /** Close the application from outside the tree. Idempotent; settles `waitUntilExit`. */
  exit(): void;
  /** Resolves with the run receipt once the terminal is restored; rejects with the run failure. */
  waitUntilExit(): Promise<SytuiRunReceipt>;
  /**
   * Resolves once every frame requested so far is painted and the input it triggered is handled
   * (immediately when the app already closed). Frames asked for later are not waited for, so it
   * also resolves while an app keeps drawing. `onCommitted` runs before the frame is written, so
   * this is how work that must not compete with the first paint waits for it. It rejects when called
   * from inside an `onCommitted` or input callback: start the wait from a continuation made outside.
   */
  whenIdle(): Promise<void>;
  /** Replace the rendered tree. State of components that stay mounted is preserved. */
  rerender(element: ReactNode): void;
  /**
   * Replace the application keymap (`RunOptions.keymap`) without remounting; see `SytuiApp.setKeymap`.
   * Before the app starts, the replacement becomes the keymap it starts with.
   */
  setKeymap(keymap: RunOptions["keymap"] | null): void;
  /** The app id: `RunOptions.id`, or a generated one. Unique among the apps running in this process. */
  readonly id: string;
  /** The merged settings of this app; resolves once the project configuration file has loaded. */
  readonly config: Promise<SytuiResolvedConfig>;
}

interface MountedRoot {
  readonly hostOptions: SourceAppOptions<null>;
  readonly render: (element: ReactNode) => void;
  readonly unmount: () => void;
  /**
   * Writes the profile summary, when profiling, and prints the first handler error nobody was told
   * of; call after the terminal is restored.
   */
  readonly finish: () => void;
}

/** Merge the layers for one run: the options argument, the environment, then the project file. */
function mergeConfig(
  options: RunOptions,
  file: SytuiConfig | undefined,
  variables: Environment | undefined,
  system?: string,
): SytuiResolvedConfig {
  return resolveConfig({
    argument: validateConfigArgument(options),
    // The other settings are those of the person who started the process.
    env: configFromEnvironment(
      variables === undefined ? processEnvironment() : processWideSettings(),
    ),
    ...(system === undefined ? {} : { system }),
    ...(file === undefined ? {} : { file }),
  });
}

function applyConfig(
  options: RunOptions,
  config: SytuiResolvedConfig,
  variables: Environment | undefined,
): RunOptions {
  // A configured depth is the user's explicit setting, so it outranks NO_COLOR.
  const depth = config.colorDepth;
  if (options.textSizing !== undefined && typeof options.textSizing !== "boolean") {
    throw configError("run options.textSizing", "expected a boolean");
  }
  if (options.density !== undefined && !["floor", "nearest", "up"].includes(options.density)) {
    throw configError("run options.density", 'expected "floor", "nearest" or "up"');
  }
  const detected = detectTerminalEnvironment(variables);
  const declared = withTextSizing(
    withHyperlinks(
      options.advanced?.environment,
      hyperlinksEnabled(config.hyperlinks, detected, variables ?? processEnvironment()),
    ),
    textSizingEnabled(options.textSizing, detected),
  );
  const environmentOption = declared === undefined ? {} : { environment: declared };
  return {
    ...options,
    ...(config.theme === undefined ? {} : { theme: config.theme }),
    strictUtilities: config.strictUtilities,
    // The browser of this machine is in front of nobody who uses another terminal.
    openLinks: config.openLinks && variables === undefined,
    profile: config.profile.enabled
      ? {
          budgetMs: config.profile.budgetMs,
          overlayKey: config.profile.overlayKey,
          ...(config.profile.file === undefined ? {} : { file: config.profile.file }),
        }
      : false,
    advanced: {
      ...options.advanced,
      ...environmentOption,
      mouseCapture:
        options.advanced?.mouseCapture ??
        // A footer leaves the wheel and text selection to the terminal unless asked otherwise.
        (options.advanced?.screenMode === "split-footer" && config.mouse === "auto"
          ? "passthrough"
          : config.mouse),
    },
    styleEnvironment: {
      ...(depth === undefined ? {} : { colorDepth: depth }),
      ...(config.colorScheme === "auto" ? {} : { colorScheme: config.colorScheme }),
      ...options.styleEnvironment,
    },
  };
}

/** The log setting and the renderer choice of one app's configuration; the native session receives them as options. */
function nativeSettings(config: SytuiResolvedConfig, options: RunOptions): NativeSettings {
  const { level, file } = config.logging;
  const environment = mergeStyleEnvironments(
    options.styleEnvironment,
    options.render?.styleEnvironment,
  );
  // Without colour the app is drawn in cells, as under NO_COLOR, unless a renderer was chosen.
  const colorless =
    environment?.noColor === true ||
    (environment?.colorDepth ?? config.colorDepth) === "monochrome";
  const renderer = config.renderer === "auto" && colorless ? "cell" : config.renderer;
  const log = level === "off" ? "" : `${level}${file === undefined ? "" : `,file=${file}`}`;
  return {
    ...(renderer === "auto" ? {} : { renderer }),
    ...(config.text === "terminal" ? { terminalText: true } : {}),
    ...(config.layout === "pixels" ? { pixelLayout: true } : {}),
    ...(log === "" ? {} : { log }),
  };
}

/** Create the root without rendering, so the caller decides when the tree first runs. */
function createReactRoot(
  options: RunOptions,
  app: { readonly services: AppServices; readonly inline: InlineBridge } | undefined,
  locale: string,
  appConsole: AppConsole | null = null,
): MountedRoot {
  const {
    actions,
    id: _appId,
    onCommitted,
    onError,
    profile,
    strictHandlers,
    strictUtilities,
    tailwind,
    density,
    openLinks,
    ...hostOptions
  } = options;
  const ownProfile = resolveProfile(profile, profileSetting());
  const resolvedProfile = appConsole === null ? ownProfile : appConsole.profile(ownProfile);
  // Without `onError` the first handler error is kept, to be printed if nothing else records it.
  let unheard: { readonly error: unknown } | null = null;
  const report =
    onError ??
    ((error: unknown) => {
      unheard ??= { error };
    });
  const assembly = createDirectAppAssembly({
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    ...(actions === undefined ? {} : { actions }),
    ...(app === undefined ? {} : { app: app.services }),
    ...(strictUtilities === undefined ? {} : { strictUtilities }),
    ...(tailwind === undefined ? {} : { tailwind }),
    ...(density === undefined ? {} : { density }),
    ...(openLinks === undefined ? {} : { openLinks }),
    ...(onCommitted === undefined ? {} : { onCommitted }),
    onError: report,
    ...(strictHandlers === undefined ? {} : { strictHandlers }),
    ...(options.advanced?.footerHeight === "auto" ? { fitHeight: true } : {}),
    ...(resolvedProfile === null ? {} : { profile: resolvedProfile }),
  });
  return {
    finish: () => {
      assembly.profiler?.finish();
      const log = logSetting() ?? "";
      if (unheard !== null && (log === "" || log === "off")) reportHandlerFailure(unheard.error);
    },
    hostOptions: {
      ...hostOptions,
      ...(app === undefined ? {} : { inline: app.inline }),
      ...(appConsole === null ? {} : { console: appConsole }),
      actions: assembly.actionRegistry,
      source: assembly.source,
      onHandlerError: assembly.onHandlerError,
    },
    render: (element) =>
      assembly.render(element, (tree) => createElement(I18nProvider, { locale }, tree)),
    unmount: assembly.unmount,
  };
}

function isTerminal(output: object): boolean {
  return Reflect.get(output, "isTTY") === true;
}

const runningIds = new Set<string>();
/** The outputs a run holds: two apps cannot draw on one terminal. */
const runningOutputs = new Map<object, string>();

/** Takes the terminal for one run and returns its config file, if it has one. */
function claimTerminal(id: string, output: object): string | null {
  requireFreeTerminal(output);
  // Whatever can throw comes before the claim: a claim left behind refuses every later run.
  checkRequestedLog();
  const file = discoverConfigFile({ entry: process.argv[1] });
  runningIds.add(id);
  runningOutputs.set(output, id);
  return file;
}

function requireFreeTerminal(output: object): void {
  const holder = runningOutputs.get(output);
  if (holder === undefined) return;
  throw new SytuiAppError({
    code: "SYTUI_APP_INVALID_STATE",
    message: `an application is already running on this terminal (id "${holder}")`,
    remedy:
      "call exit() on its handle and await waitUntilExit() before the next run(), or draw both trees in one app",
  });
}

const systemLocale = (): string | undefined =>
  localeFromSystem(processEnvironment(), () => Intl.DateTimeFormat().resolvedOptions().locale);

function closeAfterDraw(running: SytuiApp<null>, output: object): void {
  // The first effects run before the app does: a turn later the close finds it running.
  // A failed close surfaces through the run that `waitUntilExit` returns.
  queueMicrotask(() => {
    // Without a terminal the last frame is all there is: draw the state being exited from.
    const drawn = isTerminal(output)
      ? Promise.resolve()
      : running.start().then(() => running.invalidate());
    const close = () => running.close();
    observeRejection(drawn.then(close, close));
  });
}

/**
 * Start one application and own the process boundary: signal handlers,
 * fatal-failure cleanup and terminal restoration, per the default interrupt
 * policy (override with `advanced.interrupts`). The tree leaves through
 * `useApp().exit()` from `@synthryn/sytui` or the handle's `exit()`.
 */
export function run(element: ReactNode, options: RunOptions = {}): SytuiHandle {
  const unknown = Object.keys(options).find((key) => !Object.hasOwn(RUN_OPTION_NAMES, key));
  if (unknown !== undefined) {
    throw configError(`run options.${unknown}`, "no such option");
  }
  const id = options.id ?? randomUUID();
  if (runningIds.has(id)) throw new TypeError(`an application with id "${id}" is already running`);
  const output = options.advanced?.output ?? process.stdout;
  const variables = terminalVariables(options.advanced);
  const served = variables !== undefined;
  // Without a config file the app starts synchronously; with one it starts after the import.
  const file = claimTerminal(id, output);
  let app: SytuiApp<null> | null = null;
  let exitRequested = false;
  // A keymap replaced before the app exists applies as soon as it does.
  let replacedKeymap: { readonly keymap: RunOptions["keymap"] | null } | null = null;
  const exit = (): void => {
    exitRequested = true;
    if (app !== null) closeAfterDraw(app, output);
  };
  const started = (): SytuiApp<null> => {
    if (app === null) throw new TypeError("the application has not started");
    return app;
  };
  const inline = new InlineBridge();
  const services = createAppServices({
    exit,
    started,
    notifications: () => ({ route: notifications, bell }),
    inline,
    variables,
    pixels: () => pixels,
  });
  let pixels: Pick<SytuiResolvedConfig, "text" | "layout"> = { text: "pixel", layout: "cells" };
  let notifications: SytuiResolvedConfig["notifications"] = "auto";
  let bell = true;
  const configured = Promise.withResolvers<SytuiResolvedConfig>();
  observeRejection(configured.promise);
  const startedApp = Promise.withResolvers<SytuiApp<null> | null>();
  observeRejection(startedApp.promise);
  let pending = element;
  let mounted: MountedRoot | null = null;
  // Once the run is over nothing may mount again: its effects would never be cleaned up.
  let ended = false;
  let stopCopyOnSelect: (() => void) | null = null;
  let appConsole: AppConsole | null = null;
  const start: StartRun = (loaded, opened) => {
    appConsole = opened;
    const config = mergeConfig(options, loaded, variables, served ? undefined : systemLocale());
    rememberDigestsIn(options.nativeTrustCache);
    const linear =
      options.linear ??
      (!served && environmentSwitch(processEnvironment(), "SYTUI_LINEAR", configError) === true);
    const shown = linear ? linearOptions(options, output) : options;
    const settings = nativeSettings(config, shown);
    notifications = config.notifications;
    bell = config.bell;
    pixels = config;
    const { root, restoreLog } = createLoggedRoot(id, settings.log ?? "", () =>
      createReactRoot(
        applyConfig(shown, config, variables),
        { services, inline },
        config.locale,
        appConsole,
      ),
    );
    mounted = root;
    configured.resolve(config);
    return runSourceApp({ ...root.hostOptions, nativeSettings: settings }, (running) => {
      app = running;
      appConsole?.started(running);
      if (replacedKeymap !== null) running.setKeymap(replacedKeymap.keymap ?? null);
      startedApp.resolve(running);
      stopCopyOnSelect = copySelections(running, config, variables);
      // Render once the app exists: the first effects may already use the hooks.
      root.render(pending);
      if (exitRequested) exit();
    })
      .then((receipt) => {
        requireTerminal(receipt, output, exitRequested || served);
        return receipt;
      })
      .finally(() => {
        ended = true;
        mounted = null;
        stopCopyOnSelect?.();
        root.unmount();
        root.finish();
        restoreLog();
      });
  };
  const exited = startConfigured(file, hasConsole(output), options.id, start);
  // The caller may never await the handle; a rejection stays observable through it.
  let observed = false;
  exited
    .finally(() => {
      runningIds.delete(id);
      runningOutputs.delete(output);
      appConsole?.close();
    })
    .catch((cause: unknown) => {
      configured.reject(cause);
      // Nobody asked how the run ended, so nobody else will say: an app must not vanish in silence.
      if (!observed) reportRunFailure(cause, served);
    });
  // A run that ends before the app started has nothing to wait for.
  exited.then(() => startedApp.resolve(null)).catch((cause: unknown) => startedApp.reject(cause));
  return Object.freeze({
    id,
    config: configured.promise,
    exit,
    waitUntilExit: () => {
      observed = true;
      return exited;
    },
    whenIdle: () => whenRunIdle(startedApp.promise, () => ended),
    setKeymap: (next: RunOptions["keymap"] | null) => {
      if (app !== null) app.setKeymap(next ?? null);
      else replacedKeymap = { keymap: next ?? null };
    },
    rerender: (next: ReactNode) => {
      if (ended) return;
      pending = next;
      mounted?.render(next);
    },
  });
}

type StartRun = (
  loaded: SytuiConfig | undefined,
  opened: AppConsole | null,
) => Promise<SytuiRunReceipt>;

/** At once without a config file and a console; else once both are loaded. */
function startConfigured(
  file: string | null,
  watched: boolean,
  name: string | undefined,
  start: StartRun,
): Promise<SytuiRunReceipt> {
  if (watched) return openConsole(file, name).then(([loaded, opened]) => start(loaded, opened));
  if (file !== null) return loadConfigFile(file).then((loaded) => start(loaded, null));
  try {
    return start(undefined, null);
  } catch (cause: unknown) {
    return Promise.reject(cause);
  }
}

/** Only the app on the process's own terminal: any other draws for somebody else. */
function hasConsole(output: object): boolean {
  return output === process.stdout && isTerminal(output) && consoleSetting();
}

/** Loads the config file, then the console. */
async function openConsole(
  file: string | null,
  name: string | undefined,
): Promise<readonly [config: SytuiConfig | undefined, opened: AppConsole | null]> {
  const config = file === null ? undefined : await loadConfigFile(file);
  // Imported here and not at the top, so that an app without a console loads none of it.
  const { openAppConsole } = await import("./console/start.ts");
  return [config, await openAppConsole(name)];
}

/** Copies what is selected, where the settings ask for it; returns the end of that. */
function copySelections(
  running: SytuiApp<null>,
  config: SytuiResolvedConfig,
  variables: Environment | undefined,
): (() => void) | null {
  if (running.textSelection === undefined) return null;
  return installCopyOnSelect(running.textSelection, running.clipboard, () =>
    copiesOnSelect(config, detectTerminalEnvironment(variables, running.capabilities)),
  );
}

/** The log is on only while a run uses it, so a root that fails to assemble switches it off. */
function createLoggedRoot(
  id: string,
  log: string,
  create: () => MountedRoot,
): { readonly root: MountedRoot; readonly restoreLog: () => void } {
  const restoreLog = publishAppLog(id, log);
  try {
    return { root: create(), restoreLog };
  } catch (cause: unknown) {
    restoreLog();
    throw cause;
  }
}

async function whenRunIdle(
  started: Promise<SytuiApp<null> | null>,
  ended: () => boolean,
): Promise<void> {
  const running = await started;
  if (running === null || ended()) return;
  await running.whenIdle().catch((cause: unknown) => {
    // The run closing while it was waited for leaves nothing to wait for.
    if (!ended()) throw cause;
  });
}

/** Options for the in-repo test harness `createHostedApp`. */
export interface HostedAppOptions extends RunOptions {
  readonly element: ReactNode;
}

/**
 * Test harness: mount one React root on a caller-driven `SytuiApp`
 * (start, step, close, interaction). Applications use `run`.
 */
export function createHostedApp(options: HostedAppOptions): SytuiApp<null> {
  const { element, ...runOptions } = options;
  const variables = terminalVariables(runOptions.advanced);
  const config = mergeConfig(runOptions, undefined, variables);
  const { hostOptions, render, unmount } = createReactRoot(
    applyConfig(runOptions, config, variables),
    undefined,
    config.locale,
  );
  try {
    render(element);
    return createSourceApp(hostOptions);
  } catch (cause: unknown) {
    unmount();
    throw cause;
  }
}

/**
 * Without a terminal the printed frame is the result: a run that lost it failed. With one, an app
 * that ended because its terminal could not be read says so: `waitUntilExit` resolves, and a caller
 * that does not look at the receipt would end in silence and with success. An app that was asked to
 * end did, and its error is what the close could not do; a person who hangs up on a server ends
 * only their own app.
 */
function requireTerminal(receipt: SytuiRunReceipt, output: object, expected: boolean): void {
  const [issue] = receipt.close.issues;
  if (issue !== undefined && !isTerminal(output)) throw publicError(issue.error);
  if (receipt.error === null || receipt.signal !== null || expected) return;
  reportRunFailure(publicError(receipt.error));
}

function publicError(error: unknown): unknown {
  return isErrorOptions(error) ? new SytuiAppError(error) : error;
}

function isErrorOptions(value: unknown): value is SytuiAppErrorOptions {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string"
  );
}
