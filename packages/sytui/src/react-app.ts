import type { ReactNode } from "react";
import { createRoot, type ReactRootResolvedObserver } from "@sytui/react";
import { UIActionRegistry } from "@sytui/jsx";
import { createSourceApp, runSourceApp } from "./host-app.ts";
import type { SytuiApp, SytuiAppOptions, SytuiRunReceipt } from "./facade-types.ts";

/** A single React tree owns the application's state, effects and semantic UI. */
export interface ReactAppOptions extends Omit<SytuiAppOptions<null>, "source"> {
  readonly element: ReactNode;
  /** See `ReactRootOptions.onResolved`. */
  readonly onResolved?: ReactRootResolvedObserver;
}

function mountReactRoot(options: ReactAppOptions): {
  readonly hostOptions: SytuiAppOptions<null>;
  readonly unmount: () => void;
} {
  const { element, actions, onResolved, ...hostOptions } = options;
  const rootOptions =
    actions instanceof UIActionRegistry
      ? { actionRegistry: actions }
      : actions === undefined
        ? {}
        : { actions };
  const root = createRoot(onResolved === undefined ? rootOptions : { ...rootOptions, onResolved });
  try {
    root.render(element);
    return {
      hostOptions: { ...hostOptions, actions: root.actionRegistry, source: root.source },
      unmount: () => root.unmount(),
    };
  } catch (cause: unknown) {
    root.unmount();
    throw cause;
  }
}

/**
 * Create one React root and transfer its lifetime to the terminal application.
 * The caller starts, runs and closes the app and owns process signals.
 */
export function createReactApp(options: ReactAppOptions): SytuiApp<null> {
  const { hostOptions, unmount } = mountReactRoot(options);
  try {
    return createSourceApp(hostOptions);
  } catch (cause: unknown) {
    unmount();
    throw cause;
  }
}

/**
 * Run one React application until it exits and own the process boundary: signal
 * handlers, fatal-failure cleanup and terminal restoration, per the default
 * interrupt policy (override with `advanced.interrupts`).
 */
export async function runReactApp(options: ReactAppOptions): Promise<SytuiRunReceipt> {
  const { hostOptions, unmount } = mountReactRoot(options);
  try {
    return await runSourceApp(hostOptions);
  } finally {
    unmount();
  }
}
