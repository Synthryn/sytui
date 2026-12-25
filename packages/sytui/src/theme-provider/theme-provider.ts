import * as React from "react";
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
import { SytuiAppError } from "../errors.ts";
import { parseCss } from "../runtime/css-parse.ts";

import {
  normalizeThemeVariables,
  ROOT_THEME_SCOPE_ID,
  THEME_SCOPE_LIMITS,
  themeScopeLimitError,
  themeVariablesSignature,
  type ThemeScopeHost,
  type ThemeVariables,
} from "./scope-host.ts";
import { readWebStylesheet } from "./web-stylesheet.ts";

export interface ThemeScopeContextValue {
  /** Native scope identity; stable for the lifetime of the provider instance. */
  readonly scopeId: number;
  /**
   * Set values that win over the `theme` prop, applied to the same scope. `null` clears them.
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

export const ThemeScopeHostContext = createContext<ThemeScopeHost | null>(null);

/** How many providers enclose a node; the native store bounds it. */
const ThemeScopeDepthContext = createContext(0);

/** The nearest provider's scope identity and update path (root scope 0 outside any provider). */
export function useThemeScope(): ThemeScopeContextValue {
  return useContext(ThemeScopeContext);
}

export interface ThemeProviderProps {
  /** Scope-local tokens: a custom-property map, `@theme` CSS, or a `:root`/`.dark` stylesheet. */
  readonly theme?: ThemeVariables | string;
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
  readonly dark: ThemeVariables | undefined;
  readonly signature: string;
}

/** Applies the scope before any child effect runs (siblings run in order). */
function ScopeApply({
  host,
  scopeId,
  parentScopeId,
  variables,
  dark,
  signature,
}: ScopeEffectProps): null {
  // `signature` stands for `variables` and `dark`: equal contents never re-apply.
  const apply = React.useEffectEvent(
    (target: ThemeScopeHost, scope: number, parent: number, _signature: string): void => {
      target.applyScope({
        scopeId: scope,
        parentScopeId: parent,
        variables,
        ...(dark === undefined ? {} : { dark }),
      });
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
 * Declares a native theme scope. Changing `theme` or calling `setTheme` updates the same scope
 * without remounting children.
 */
export function ThemeProvider({
  theme,
  mode,
  host: hostProp,
  children,
}: ThemeProviderProps): ReactElement {
  const parent = useContext(ThemeScopeContext);
  const contextHost = useContext(ThemeScopeHostContext);
  const depth = useContext(ThemeScopeDepthContext) + 1;
  const host = hostProp ?? contextHost;
  if (host === null) throw new Error("ThemeProvider needs a host prop or a ThemeScopeHostContext");
  if (depth > THEME_SCOPE_LIMITS.depth) throw themeScopeLimitError();
  if (mode !== undefined && mode !== "dark" && mode !== "light") {
    throw propError("mode", 'expected "dark" or "light"');
  }
  const [scopeId] = useState(() => host.allocateScopeId());
  const [override, setOverride] = useState<ThemeVariables | null>(null);
  const tokens = useMemo(() => parseTheme(theme), [theme]);
  const merged = normalizeThemeVariables({
    ...tokens.variables,
    ...override,
    ...(mode === undefined ? {} : { "--sytui-color-scheme": mode }),
  });
  // `setTheme` wins over the sheet's `.dark` block as it does over the rest of the `theme` prop.
  const dark = useMemo(
    () =>
      tokens.dark === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(tokens.dark).filter(([name]) => override?.[name] === undefined),
          ),
    [tokens, override],
  );
  const signature = `${themeVariablesSignature(merged)}${
    dark === undefined ? "" : themeVariablesSignature(dark)
  }`;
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
    createElement(
      ThemeScopeDepthContext.Provider,
      { value: depth },
      createElement(ScopeApply, {
        host,
        scopeId,
        parentScopeId: parent.scopeId,
        variables: merged,
        dark,
        signature,
      }),
      createElement("theme-scope", { scopeId }, children),
      createElement(ScopeRelease, { host, scopeId }),
    ),
  );
}

interface ParsedTheme {
  readonly variables: ThemeVariables;
  readonly dark?: ThemeVariables;
}

function propError(prop: "theme" | "mode", expected: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_RENDER_FAILURE",
    message: `invalid ThemeProvider \`${prop}\` prop: ${expected}`,
    remedy: `pass a valid \`${prop}\` or leave it out`,
  });
}

function parseTheme(theme: ThemeVariables | string | undefined): ParsedTheme {
  if (theme === undefined) return { variables: {} };
  if (typeof theme !== "string" && (typeof theme !== "object" || theme === null)) {
    throw propError("theme", "expected a custom-property map or CSS text");
  }
  try {
    return typeof theme === "string"
      ? parseStylesheet(theme)
      : { variables: normalizeThemeVariables(theme) };
  } catch (cause: unknown) {
    throw propError("theme", cause instanceof Error ? cause.message : String(cause));
  }
}

function parseStylesheet(theme: string): ParsedTheme {
  const sheet = readWebStylesheet(theme);
  const variables: Record<string, string> = {};
  const root = parseCss(sheet?.css ?? theme);
  for (const node of root.nodes) {
    if (node.type === "comment") continue;
    if (node.type !== "atrule" || node.name !== "theme" || node.nodes === undefined) {
      // A web stylesheet may keep `@keyframes` and custom variants, which a scope has no use for.
      if (sheet !== null) continue;
      throw new TypeError("ThemeProvider CSS must contain @theme custom-property declarations");
    }
    for (const declaration of node.nodes) {
      if (declaration.type === "comment") continue;
      if (declaration.type !== "decl" || !declaration.prop.startsWith("--")) {
        if (sheet !== null) continue;
        throw new TypeError("ThemeProvider @theme accepts only custom-property declarations");
      }
      // A self-reference would be a cycle in a scope.
      if (sheet !== null && declaration.value === `var(${declaration.prop})`) continue;
      variables[declaration.prop] = declaration.value;
    }
  }
  if (sheet === null) return { variables: normalizeThemeVariables(variables) };
  return {
    variables: normalizeThemeVariables({ ...variables, ...sheet.light }),
    dark: normalizeThemeVariables(sheet.dark),
  };
}
