// A namespace import: React 17 has no `useSyncExternalStore`, and a named import of it would fail to
// link before the version check could say so.
import * as React from "react";
import type { ReactNode } from "react";
import { devStatus } from "../runtime/dev-status.ts";

const subscribe = (listener: () => void): (() => void) => {
  const { listeners } = devStatus();
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = (): string | null => devStatus().text;

/** A failed update or build, over the top rows of the old app, so its first line always fits. */
function DevStatusLine(): ReactNode {
  const text = React.useSyncExternalStore(subscribe, read);
  if (text === null) return null;
  return React.createElement(
    "div",
    { className: "absolute top-0 left-0 right-0 flex flex-col bg-red-900 text-white" },
    React.createElement("span", null, `sytui dev: ${text}`),
  );
}

/** Keeps the process alive when the app throws; a Fast Refresh retries the failed tree. */
class DevErrorBoundary extends React.Component<
  { readonly children?: ReactNode },
  { readonly failure: { readonly error: unknown } | null }
> {
  override state: { readonly failure: { readonly error: unknown } | null } = { failure: null };

  static getDerivedStateFromError(error: unknown): { failure: { error: unknown } } {
    return { failure: { error } };
  }

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === null) return this.props.children;
    const { error } = failure;
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    return React.createElement(
      "div",
      { className: "flex flex-col p-1" },
      React.createElement(
        "span",
        { className: "font-bold text-red-500" },
        "The app threw while rendering. It is still running: fix the file and save.",
      ),
      React.createElement("span", null, text),
    );
  }
}

/** What `sytui dev` wraps around the app; `run()` uses it when `SYTUI_DEV` is set. */
export function devRoot(element: ReactNode): ReactNode {
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(DevErrorBoundary, null, element),
    React.createElement(DevStatusLine),
  );
}
