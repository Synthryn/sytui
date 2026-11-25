import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useEffectEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { parseCss } from "../runtime/css-parse.ts";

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
  /** Scope-local `@theme` tokens, as a custom-property map or CSS. */
  readonly theme: ThemeVariables | string;
  /** Overrides the inherited color scheme for `dark:` utilities. */
  readonly mode?: "dark" | "light";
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
  // `signature` stands for `variables`: equal contents never re-apply.
  const apply = useEffectEvent(
    (target: ThemeScopeHost, scope: number, parent: number, _signature: string): void => {
      target.applyScope({ scopeId: scope, parentScopeId: parent, variables });
    },
  );
  useLayoutEffect(
    () => apply(host, scopeId, parentScopeId, signature),
    [host, scopeId, parentScopeId, signature],
  );
  return null;
}

/** Releases the scope after every nested provider's release (it renders last). */
function ScopeRelease({ host, scopeId }: Pick<ScopeEffectProps, "host" | "scopeId">): null {
  useLayoutEffect(() => () => host.releaseScope(scopeId), [host, scopeId]);
  return null;
}

/**
 * Declares a native theme scope. The scope identity is allocated once per
 * mounted provider; changing `theme` (or calling `setTheme`) re-applies the
 * values to the same scope and never remounts children.
 */
export function ThemeProvider({
  theme,
  mode,
  host: hostProp,
  children,
}: ThemeProviderProps): ReactElement {
  const parent = useContext(ThemeScopeContext);
  const contextHost = useContext(ThemeScopeHostContext);
  const host = hostProp ?? contextHost;
  if (host === null) throw new Error("ThemeProvider needs a host prop or a ThemeScopeHostContext");
  const [scopeId] = useState(() => host.allocateScopeId());
  const [override, setOverride] = useState<ThemeVariables | null>(null);
  const tokens = useMemo(() => parseTheme(theme), [theme]);
  const merged = normalizeThemeVariables({
    ...tokens,
    ...override,
    ...(mode === undefined ? {} : { "--sytui-color-scheme": mode }),
  });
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
    createElement("theme-scope", { scopeId }, children),
    createElement(ScopeRelease, { host, scopeId }),
  );
}

function parseTheme(theme: ThemeVariables | string): ThemeVariables {
  if (typeof theme !== "string") return normalizeThemeVariables(theme);
  const variables: Record<string, string> = {};
  const root = parseCss(theme);
  for (const node of root.nodes) {
    if (node.type === "comment") continue;
    if (node.type !== "atrule" || node.name !== "theme" || node.nodes === undefined) {
      throw new TypeError("ThemeProvider CSS must contain @theme custom-property declarations");
    }
    for (const declaration of node.nodes) {
      if (declaration.type === "comment") continue;
      if (declaration.type !== "decl" || !declaration.prop.startsWith("--")) {
        throw new TypeError("ThemeProvider @theme accepts only custom-property declarations");
      }
      variables[declaration.prop] = declaration.value;
    }
  }
  return normalizeThemeVariables(variables);
}
