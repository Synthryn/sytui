import { createElement, type ReactNode } from "react";
import type { AppServices, ReactRootCommittedObserver } from "@sytui/react";
import { I18nProvider } from "./components/shared/i18n.ts";
import { createSourceApp, runSourceApp } from "./host-app.ts";
import type { SourceAppOptions } from "./host-source.ts";
import { createDirectAppAssembly } from "./direct-app-assembly.ts";
import type { TailwindCompilerOptions } from "./tailwind/compiler.ts";
import { logEvent } from "./logging.ts";
import { resolveProfile } from "./profile/index.ts";
import type { SytuiApp, SytuiAppOptions, SytuiRunReceipt } from "./facade-types.ts";
import type { SytuiConfig, SytuiResolvedConfig } from "./config/types.ts";
import { discoverConfigFile, loadConfigFile } from "./config/load.ts";
import { configFromEnvironment, localeFromSystem, resolveConfig } from "./config/resolve.ts";
import { validateConfigArgument } from "./config/validate.ts";

/** Options for `run`: the application options plus every `SytuiConfig` setting. */
export interface RunOptions extends SytuiAppOptions, SytuiConfig {
  /** See `ReactRootOptions.onCommitted`. */
  readonly onCommitted?: ReactRootCommittedObserver;
  /** The application's own Tailwind `@theme` and `@custom-variant` entries, added to the default theme. */
  readonly tailwind?: TailwindCompilerOptions;
}

/** The running application, returned synchronously by `run`. */
export interface SytuiHandle {
  /** Close the application from outside the tree. Idempotent; settles `waitUntilExit`. */
  exit(): void;
  /** Resolves with the run receipt once the terminal is restored; rejects with the run failure. */
  waitUntilExit(): Promise<SytuiRunReceipt>;
  /** Replace the rendered tree. State of components that stay mounted is preserved. */
  rerender(element: ReactNode): void;
}

interface MountedRoot {
  readonly hostOptions: SourceAppOptions<null>;
  readonly render: (element: ReactNode) => void;
  readonly unmount: () => void;
  /** Reports what still ran through the legacy pipeline. */
  readonly logLegacyUsage: () => void;
  /** Writes the profile summary, when profiling; call after the terminal is restored. */
  readonly finishProfile: () => void;
}

/** Merge the layers for one run: the options argument, the environment, then the project file. */
function mergeConfig(
  options: RunOptions,
  file: SytuiConfig | undefined,
  system?: string,
): SytuiResolvedConfig {
  return resolveConfig({
    argument: validateConfigArgument(options),
    env: configFromEnvironment(process.env),
    ...(system === undefined ? {} : { system }),
    ...(file === undefined ? {} : { file }),
  });
}

/** Feed the resolved settings the facade already understands into its options. */
function applyConfig(options: RunOptions, config: SytuiResolvedConfig): RunOptions {
  // NO_COLOR is a terminal standard: a configured depth never overrides it.
  const depth = (process.env.NO_COLOR ?? "") === "" ? config.colorDepth : undefined;
  return {
    ...options,
    ...(config.theme === undefined ? {} : { theme: config.theme }),
    strictUtilities: config.strictUtilities,
    profile: config.profile.enabled
      ? {
          budgetMs: config.profile.budgetMs,
          overlayKey: config.profile.overlayKey,
          ...(config.profile.file === undefined ? {} : { file: config.profile.file }),
        }
      : false,
    advanced: {
      ...options.advanced,
      mouseCapture: options.advanced?.mouseCapture ?? config.mouse,
    },
    ...(depth === undefined || options.styleEnvironment?.colorDepth !== undefined
      ? {}
      : { styleEnvironment: { ...options.styleEnvironment, colorDepth: depth } }),
  };
}

/** The native terminal reads `SYTUI_RENDERER` itself, so publish a configured cell preference. */
function publishRenderer(config: SytuiResolvedConfig): () => void {
  const previous = process.env.SYTUI_RENDERER;
  if (config.renderer !== "cell" || previous === "cell") return () => undefined;
  process.env.SYTUI_RENDERER = "cell";
  return () => {
    if (previous === undefined) delete process.env.SYTUI_RENDERER;
    else process.env.SYTUI_RENDERER = previous;
  };
}

/** The native logger reads `SYTUI_LOG` itself, so publish the merged setting for the run. */
function publishLogging(config: SytuiResolvedConfig): () => void {
  const previous = process.env.SYTUI_LOG;
  const { level, file } = config.logging;
  const setting = level === "off" ? "" : `${level}${file === undefined ? "" : `,file=${file}`}`;
  if (setting === "" || setting === previous) return () => undefined;
  process.env.SYTUI_LOG = setting;
  return () => {
    if (previous === undefined) delete process.env.SYTUI_LOG;
    else process.env.SYTUI_LOG = previous;
  };
}

let activeConfig: SytuiResolvedConfig | null = null;

/** The settings of the most recent `run()` after merging, for tooling such as the profiler. */
export function getResolvedConfig(): SytuiResolvedConfig | null {
  return activeConfig;
}

/** Create the root without rendering, so the caller decides when the tree first runs. */
function createReactRoot(
  options: RunOptions,
  app: AppServices | undefined,
  locale: string,
): MountedRoot {
  const { actions, onCommitted, profile, strictUtilities, tailwind, ...hostOptions } = options;
  const resolvedProfile = resolveProfile(profile, process.env.SYTUI_PROFILE);
  const assembly = createDirectAppAssembly({
    ...(actions === undefined ? {} : { actions }),
    ...(app === undefined ? {} : { app }),
    ...(strictUtilities === undefined ? {} : { strictUtilities }),
    ...(tailwind === undefined ? {} : { tailwind }),
    ...(onCommitted === undefined ? {} : { onCommitted }),
    ...(resolvedProfile === null ? {} : { profile: resolvedProfile }),
  });
  return {
    finishProfile: () => {
      assembly.profiler?.finish();
    },
    hostOptions: { ...hostOptions, actions: assembly.actionRegistry, source: assembly.source },
    render: (element) => assembly.render(createElement(I18nProvider, { locale }, element)),
    unmount: assembly.unmount,
    logLegacyUsage: () => {
      const { byComponent, ...counts } = assembly.legacyUsage.snapshot;
      logEvent("info", "sytui.legacy.usage", {
        ...counts,
        byComponent: JSON.stringify(byComponent),
      });
    },
  };
}

/**
 * Start one application and own the process boundary: signal handlers,
 * fatal-failure cleanup and terminal restoration, per the default interrupt
 * policy (override with `advanced.interrupts`). The tree leaves through
 * `useApp().exit()` from `@sytui/react` or the handle's `exit()`.
 */
export function run(element: ReactNode, options: RunOptions = {}): SytuiHandle {
  let app: SytuiApp<null> | null = null;
  let exitRequested = false;
  const exit = (): void => {
    exitRequested = true;
    // A failed close surfaces through the run that `waitUntilExit` returns.
    void app?.close().catch(() => undefined);
  };
  const started = (): SytuiApp<null> => {
    if (app === null) throw new TypeError("the application has not started");
    return app;
  };
  const services: AppServices = {
    exit,
    clipboard: { write: async (text) => started().clipboard.write(text) },
    capabilities: {
      get snapshot() {
        return started().capabilities.snapshot;
      },
      get pointer() {
        return started().capabilities.pointer;
      },
      get: (feature) => started().capabilities.get(feature),
      supports: (feature) => started().capabilities.supports(feature),
    },
  };
  let pending = element;
  let mounted: MountedRoot | null = null;
  const start = (file: SytuiConfig | undefined): Promise<SytuiRunReceipt> => {
    const config = mergeConfig(options, file, localeFromSystem(process.env));
    const restoreLogging = publishLogging(config);
    const restoreRenderer = publishRenderer(config);
    activeConfig = config;
    mounted = createReactRoot(applyConfig(options, config), services, config.locale);
    const root = mounted;
    return runSourceApp(root.hostOptions, (running) => {
      app = running;
      // Render once the app exists: the first effects may already use the hooks.
      root.render(pending);
      if (exitRequested) exit();
    }).finally(() => {
      root.unmount();
      root.logLegacyUsage();
      root.finishProfile();
      restoreRenderer();
      restoreLogging();
    });
  };
  // Without a config file the app starts synchronously; with one it starts after the import.
  const file = discoverConfigFile({ entry: process.argv[1] });
  const begin = (loaded: SytuiConfig | undefined): Promise<SytuiRunReceipt> => {
    try {
      return start(loaded);
    } catch (cause: unknown) {
      return Promise.reject(cause);
    }
  };
  const exited = file === null ? begin(undefined) : loadConfigFile(file).then(begin);
  // The caller may never await the handle; a rejection stays observable through it.
  exited.catch(() => undefined);
  return Object.freeze({
    exit,
    waitUntilExit: () => exited,
    rerender: (next: ReactNode) => {
      pending = next;
      mounted?.render(next);
    },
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
  const config = mergeConfig(runOptions, undefined);
  const { hostOptions, render, unmount } = createReactRoot(
    applyConfig(runOptions, config),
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
