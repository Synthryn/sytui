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
 * `ThemeProvider`'s own `mode` below it. A token declared by the application's `@theme` or theme,
 * or by an enclosing provider, keeps that value. `application` is what the app declares in each
 * scheme; it and `rootVariables` are declared at the root.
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
  application: (scheme: ColorScheme) => Readonly<Record<string, string>> = () => ({}),
): {
  readonly follow: (scheme: ColorScheme) => void;
  readonly apply: (update: ThemeScopeUpdate) => void;
  readonly release: (scopeId: number) => void;
} {
  const tokens = schemeTokens(theme);
  const scopes = new Map<number, Scope>();
  // The compiled defaults are the dark set, so a dark start declares only the application's own.
  let rootScheme: ColorScheme = "dark";
  const rootOf = (scheme: ColorScheme): Record<string, string> => ({
    ...(scheme === "dark" ? {} : Object.fromEntries(tokens(scheme))),
    ...application(scheme),
    ...rootVariables,
  });
  const first = rootOf(rootScheme);
  if (Object.keys(first).length > 0) target.set(ROOT_SCOPE, ROOT_SCOPE, first);

  /** The names the enclosing providers declare, and the nearest `mode` among them. */
  const declaredAbove = (
    scopeId: number,
  ): { readonly names: ReadonlySet<string>; readonly mode: ColorScheme | undefined } => {
    const names = new Set<string>();
    let mode: ColorScheme | undefined;
    for (let at = scopes.get(scopeId); at !== undefined; at = scopes.get(at.update.parentScopeId)) {
      for (const name of Object.keys(at.update.variables)) names.add(name);
      for (const name of Object.keys(at.update.dark ?? {})) names.add(name);
      mode ??= modeOf(at.update.variables);
    }
    return { names, mode };
  };
  const variablesOf = ({
    variables,
    dark,
    parentScopeId,
  }: ThemeScopeUpdate): Record<string, string> => {
    const own = modeOf(variables);
    if (own === undefined && dark === undefined) return { ...variables };
    const above = declaredAbove(parentScopeId);
    const declared = { ...variables, ...((own ?? above.mode ?? rootScheme) === "dark" && dark) };
    if (own === undefined) return declared;
    const inherited = [...tokens(own), ...Object.entries(application(own))];
    return {
      ...Object.fromEntries(inherited.filter(([name]) => !above.names.has(name))),
      ...declared,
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
      target.set(ROOT_SCOPE, ROOT_SCOPE, rootOf(scheme));
      for (const scope of scopes.values()) send(scope, false);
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

function modeOf(variables: Readonly<Record<string, string>>): ColorScheme | undefined {
  const mode = variables[SCHEME_VARIABLE];
  return mode === "dark" || mode === "light" ? mode : undefined;
}
