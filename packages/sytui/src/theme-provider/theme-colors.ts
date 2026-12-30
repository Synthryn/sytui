/** The values of the theme's colour tokens, for what draws with colour channels instead of classes. */
// A namespace import: React 17 has no `useSyncExternalStore`, and a named import of it would fail to
// link before the version check can say so.
import * as React from "react";
import { createContext, useContext } from "react";
import { useThemeScope } from "./theme-provider.ts";

export interface ThemeColorSource {
  /** The CSS value of `name` in the theme scope `scopeId`, with its `var()`s followed. */
  readonly read: (scopeId: number, name: string) => string | undefined;
  /** Calls `listener` after a scope or the colour scheme changed; returns an unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
}

export const ThemeColorContext = createContext<ThemeColorSource | null>(null);

const unsubscribed = (): (() => void) => () => undefined;

/** The values of `names` where this component is, one per line; an undeclared name leaves its line empty. */
export function useThemeValues(names: readonly string[]): string {
  const source = useContext(ThemeColorContext);
  const { scopeId } = useThemeScope();
  const read = (): string => names.map((name) => source?.read(scopeId, name) ?? "").join("\n");
  return React.useSyncExternalStore(source?.subscribe ?? unsubscribed, read, read);
}
