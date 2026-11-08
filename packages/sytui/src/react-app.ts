import type { ReactNode } from "react";
import { createRoot, type AppServices, type ReactRootCommittedObserver } from "@sytui/react";
import { UIActionRegistry } from "@sytui/jsx";
import { createSourceApp, runSourceApp } from "./host-app.ts";
import type { SourceAppOptions } from "./host-source.ts";
import { reactRootFrameSource } from "./react-root-source.ts";
import type { SytuiApp, SytuiAppOptions, SytuiRunReceipt } from "./facade-types.ts";

/** Options for `run`. */
export interface RunOptions extends SytuiAppOptions {
  /** See `ReactRootOptions.onCommitted`. */
  readonly onCommitted?: ReactRootCommittedObserver;
  /** Fail on unsupported utility tokens instead of dropping them with a development warning. */
  readonly strictUtilities?: boolean;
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
}

/** Create the root without rendering, so the caller decides when the tree first runs. */
function createReactRoot(options: RunOptions, app: AppServices | undefined): MountedRoot {
  const { actions, onCommitted, strictUtilities, ...hostOptions } = options;
  const rootOptions = {
    ...(actions instanceof UIActionRegistry
      ? { actionRegistry: actions }
      : actions === undefined
        ? {}
        : { actions }),
    ...(onCommitted === undefined ? {} : { onCommitted }),
    ...(app === undefined ? {} : { app }),
  };
  const root = createRoot(rootOptions);
  return {
    hostOptions: {
      ...hostOptions,
      render: {
        ...hostOptions.render,
        ...(strictUtilities === undefined ? {} : { strictUtilities }),
      },
      actions: root.actionRegistry,
      source: reactRootFrameSource(root),
    },
    render: (next) => root.render(next),
    unmount: () => root.unmount(),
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
  }).finally(mounted.unmount);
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
