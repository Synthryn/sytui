import type { ReactNode } from "react";
import type { AppServices, ReactRootCommittedObserver } from "@sytui/react";
import { createSourceApp, runSourceApp } from "./host-app.ts";
import type { SourceAppOptions } from "./host-source.ts";
import { createDirectAppAssembly } from "./direct-app-assembly.ts";
import type { TailwindCompilerOptions } from "./tailwind/compiler.ts";
import { logEvent } from "./logging.ts";
import { resolveProfile, type ProfileOptions } from "./profile/index.ts";
import type { SytuiApp, SytuiAppOptions, SytuiRunReceipt } from "./facade-types.ts";

/** Options for `run`. */
export interface RunOptions extends SytuiAppOptions {
  /** See `ReactRootOptions.onCommitted`. */
  readonly onCommitted?: ReactRootCommittedObserver;
  /** Fail on unsupported utility tokens instead of dropping them with a development warning. */
  readonly strictUtilities?: boolean;
  /** The application's own Tailwind `@theme` and `@custom-variant` entries, added to the default theme. */
  readonly tailwind?: TailwindCompilerOptions;
  /**
   * Developer profiling: per-frame `sytui.profile.frame` records, `sytui.profile.slow` warnings, an
   * exit summary and a toggleable overlay. `true` or `SYTUI_PROFILE=1` enable it; see the README.
   */
  readonly profile?: boolean | ProfileOptions;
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

/** Create the root without rendering, so the caller decides when the tree first runs. */
function createReactRoot(options: RunOptions, app: AppServices | undefined): MountedRoot {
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
    render: assembly.render,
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
  const exit = (): void => {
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
  const mounted = createReactRoot(options, services);
  const exited = runSourceApp(mounted.hostOptions, (running) => {
    app = running;
    // Render once the app exists: the first effects may already use the hooks.
    mounted.render(element);
  }).finally(() => {
    mounted.unmount();
    mounted.logLegacyUsage();
    mounted.finishProfile();
  });
  // The caller may never await the handle; a rejection stays observable through it.
  exited.catch(() => undefined);
  return Object.freeze({
    exit,
    waitUntilExit: () => exited,
    rerender: mounted.render,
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
  const { hostOptions, render, unmount } = createReactRoot(runOptions, undefined);
  try {
    render(element);
    return createSourceApp(hostOptions);
  } catch (cause: unknown) {
    unmount();
    throw cause;
  }
}
