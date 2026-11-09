import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  normalizeThemeVariables,
  ROOT_THEME_SCOPE_ID,
  themeVariablesSignature,
  type ThemeScopeHost,
  type ThemeVariables,
} from "./scope-host.ts";

export interface ThemeScopeContextValue {
  /** Native scope identity; stable for the lifetime of the provider instance. */
  readonly scopeId: number;
  /**
   * Replace the provider's imperative override layer (`null` clears it). The
   * override wins over the `variables` prop and updates values in place.
   */
  readonly setTheme: (variables: ThemeVariables | null) => void;
}

const ROOT_CONTEXT: ThemeScopeContextValue = Object.freeze({
  scopeId: ROOT_THEME_SCOPE_ID,
  setTheme: () => {
    throw new Error("the root theme scope is not controlled by a ThemeProvider");
  },
});

const ThemeScopeContext = createContext<ThemeScopeContextValue>(ROOT_CONTEXT);

/** The native session's scope host, supplied once near the root by the integrator. */
export const ThemeScopeHostContext = createContext<ThemeScopeHost | null>(null);

/** The nearest provider's scope identity and update path (root scope 0 outside any provider). */
export function useThemeScope(): ThemeScopeContextValue {
  return useContext(ThemeScopeContext);
}

export interface ThemeProviderProps {
  /** Scope-local CSS custom properties (`--name: value`); nested providers inherit and override. */
  readonly variables?: ThemeVariables;
  /** Overrides the host from `ThemeScopeHostContext`; must stay the same for the provider's life. */
  readonly host?: ThemeScopeHost;
  readonly children?: ReactNode;
}

interface ScopeEffectProps {
  readonly host: ThemeScopeHost;
  readonly scopeId: number;
  readonly parentScopeId: number;
  readonly variables: ThemeVariables;
  readonly signature: string;
}

/** Applies the scope before any child effect runs (siblings run in order). */
function ScopeApply({
  host,
  scopeId,
  parentScopeId,
  variables,
  signature,
}: ScopeEffectProps): null {
  useLayoutEffect(() => {
    host.applyScope({ scopeId, parentScopeId, variables });
    // `signature` stands for `variables`: equal contents never re-apply.
  }, [host, scopeId, parentScopeId, signature]);
  return null;
}

/** Releases the scope after every nested provider's release (it renders last). */
function ScopeRelease({ host, scopeId }: Pick<ScopeEffectProps, "host" | "scopeId">): null {
  useLayoutEffect(() => () => host.releaseScope(scopeId), [host, scopeId]);
  return null;
}

/**
 * Declares a native theme scope. The scope identity is allocated once per
 * mounted provider; changing `variables` (or calling `setTheme`) re-applies the
 * values to the same scope and never remounts children.
 */
export function ThemeProvider({
  variables,
  host: hostProp,
  children,
}: ThemeProviderProps): ReactElement {
  const parent = useContext(ThemeScopeContext);
  const contextHost = useContext(ThemeScopeHostContext);
  const host = hostProp ?? contextHost;
  if (host === null) throw new Error("ThemeProvider needs a host prop or a ThemeScopeHostContext");
  const [scopeId] = useState(() => host.allocateScopeId());
  const [override, setOverride] = useState<ThemeVariables | null>(null);
  const merged = normalizeThemeVariables({ ...variables, ...override });
  const signature = themeVariablesSignature(merged);
  const context = useMemo<ThemeScopeContextValue>(
    () => ({
      scopeId,
      setTheme: (next) => setOverride(next === null ? null : normalizeThemeVariables(next)),
    }),
    [scopeId],
  );
  return createElement(
    ThemeScopeContext.Provider,
    { value: context },
    createElement(ScopeApply, {
      host,
      scopeId,
      parentScopeId: parent.scopeId,
      variables: merged,
      signature,
    }),
    children,
    createElement(ScopeRelease, { host, scopeId }),
  );
}
