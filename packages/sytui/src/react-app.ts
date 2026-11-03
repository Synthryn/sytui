import type { ReactNode } from "react";
import { createRoot, type ReactRootResolvedObserver } from "@sytui/react";
import { UIActionRegistry } from "@sytui/jsx";
import { createApp } from "./index.ts";
import type { SytuiApp, SytuiAppOptions } from "./facade-types.ts";

/** A single React tree owns the application's state, effects and semantic UI. */
export interface ReactAppOptions extends Omit<SytuiAppOptions<null>, "source"> {
  readonly element: ReactNode;
  /** See `ReactRootOptions.onResolved`. */
  readonly onResolved?: ReactRootResolvedObserver;
}

/** Create one React root and transfer its lifetime to the terminal application. */
export function createReactApp(options: ReactAppOptions): SytuiApp<null> {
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
    return createApp({ ...hostOptions, actions: root.actionRegistry, source: root.source });
  } catch (cause: unknown) {
    root.unmount();
    throw cause;
  }
}
