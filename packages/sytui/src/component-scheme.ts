import { DEFAULT_COMPONENT_THEME, LIGHT_COMPONENT_THEME } from "./components/shared/tokens.ts";
import type { ThemeScopeUpdate } from "./theme-provider/index.ts";

export type ColorScheme = "dark" | "light";

const ROOT_SCOPE = 0;
const SCHEME_VARIABLE = "--sytui-color-scheme";

interface Scope {
  readonly update: ThemeScopeUpdate;
  sent: string;
}

/** The component tokens of `scheme` that an `@theme` source leaves to the defaults. */
function schemeTokens(theme: string): (scheme: ColorScheme) => readonly [string, string][] {
  const css = theme.replaceAll(/\/\*[\s\S]*?\*\//gu, "");
  const declared = new Set([...css.matchAll(/(--[\w-]*\*?)\s*:/gu)].map(([, name]) => name));
  // `--color-*: initial` clears every default, and so does `--*: initial`.
  const cleared = declared.has("--color-*") || declared.has("--*");
  const open = (values: Readonly<Record<string, string>>): readonly [string, string][] =>
    cleared ? [] : Object.entries(values).filter(([name]) => !declared.has(name));
  const tokens = { dark: open(DEFAULT_COMPONENT_THEME), light: open(LIGHT_COMPONENT_THEME) };
  return (scheme) => tokens[scheme];
}

/**
 * Gives the component tokens the values of the scheme in force: the terminal's at the root, and a
 * `ThemeProvider`'s own `mode` below it. A token declared by the application's `@theme` or by an
 * enclosing provider keeps that value. `rootVariables` stay declared at the root in every scheme.
 */
export function createComponentScheme(
  theme: string,
  target: {
    readonly set: (
      scopeId: number,
      parentScopeId: number,
      variables: Readonly<Record<string, string>>,
    ) => void;
    readonly remove: (scopeId: number) => void;
  },
  rootVariables: Readonly<Record<string, string>> = {},
): {
  readonly follow: (scheme: ColorScheme) => void;
  readonly apply: (update: ThemeScopeUpdate) => void;
  readonly release: (scopeId: number) => void;
} {
  const tokens = schemeTokens(theme);
  const scopes = new Map<number, Scope>();
  // The compiled defaults are the dark set, so a dark start declares nothing.
  let rootScheme: ColorScheme = "dark";
  if (Object.keys(rootVariables).length > 0) target.set(ROOT_SCOPE, ROOT_SCOPE, rootVariables);

  const declaredAbove = (scopeId: number): ReadonlySet<string> => {
    const names = new Set<string>();
    for (let at = scopes.get(scopeId); at !== undefined; at = scopes.get(at.update.parentScopeId)) {
      for (const name of Object.keys(at.update.variables)) names.add(name);
    }
    return names;
  };
  const variablesOf = ({ variables, parentScopeId }: ThemeScopeUpdate): Record<string, string> => {
    const mode = variables[SCHEME_VARIABLE];
    if (mode !== "dark" && mode !== "light") return { ...variables };
    const above = declaredAbove(parentScopeId);
    return {
      ...Object.fromEntries(tokens(mode).filter(([name]) => !above.has(name))),
      ...variables,
    };
  };
  const send = (scope: Scope, always: boolean): void => {
    const { scopeId, parentScopeId } = scope.update;
    const variables = variablesOf(scope.update);
    const sent = JSON.stringify(variables);
    if (!always && sent === scope.sent) return;
    scope.sent = sent;
    target.set(scopeId, parentScopeId, variables);
  };

  return {
    follow: (scheme) => {
      if (scheme === rootScheme) return;
      rootScheme = scheme;
      target.set(
        ROOT_SCOPE,
        ROOT_SCOPE,
        scheme === "dark"
          ? rootVariables
          : { ...Object.fromEntries(tokens(scheme)), ...rootVariables },
      );
    },
    apply: (update) => {
      const scope: Scope = { update, sent: "" };
      scopes.set(update.scopeId, scope);
      send(scope, true);
      // A provider that starts or stops declaring a token changes what its descendants may default.
      for (const other of scopes.values()) if (other !== scope) send(other, false);
    },
    release: (scopeId) => {
      scopes.delete(scopeId);
      target.remove(scopeId);
    },
  };
}
