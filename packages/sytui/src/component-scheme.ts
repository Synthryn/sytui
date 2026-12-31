import {
  DEFAULT_COMPONENT_THEME,
  FOLLOWING_TOKENS,
  LIGHT_COMPONENT_THEME,
} from "./components/shared/tokens.ts";
import { ansi16Drawn, readableTextOn } from "./core/style-contrast.ts";
import type { ThemeScopeUpdate } from "./theme-provider/index.ts";
import type { ThemeColorSource } from "./theme-provider/theme-colors.ts";

export type ColorScheme = "dark" | "light";

const ROOT_SCOPE = 0;
const SCHEME_VARIABLE = "--sytui-color-scheme";
const RING = "--color-ring";
const RING_TEXT = "--color-ring-foreground";
const REFERENCE = /var\(\s*(--[^\s,()]+)/gu;
/** A whole `var()` call: its name and fallback, which may call a colour function. */
const VAR_CALL = /var\(\s*(--[^\s,()]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/gu;

type Variables = Readonly<Record<string, string>>;

interface Scope {
  readonly update: ThemeScopeUpdate;
  sent: string;
  /** What the scope declares natively, as last resolved. */
  values: Variables;
}

/** The custom properties an `@theme` source declares. */
function declarationsOf(theme: string): ReadonlyMap<string, string> {
  const css = theme.replaceAll(/\/\*[\s\S]*?\*\//gu, "");
  return new Map(
    [...css.matchAll(/(--[\w-]*\*?)\s*:([^;{}]*)/gu)].map(([, name = "", value = ""]) => [
      name,
      value.trim(),
    ]),
  );
}

/**
 * The color `variables` lead `start` to, through any `var()`. Without `compiled`, a color that only the
 * `@theme` source sets is not theirs and gives `undefined`.
 */
function colorOf(
  start: string,
  variables: Variables,
  source: ReadonlyMap<string, string>,
  compiled: boolean,
): string | undefined {
  let name = start;
  let own = compiled;
  // The bound ends a cycle.
  for (let hops = 0; hops < 8; hops += 1) {
    own ||= variables[name] !== undefined;
    const value = variables[name] ?? source.get(name);
    if (value === undefined) return undefined;
    const next = /^var\(\s*(--[\w-]+)\s*\)$/u.exec(value)?.[1];
    if (next === undefined) return own ? value : undefined;
    name = next;
  }
  return undefined;
}

/** What the enclosing providers declare: names, the nearest `mode`, and whether a ring color. */
function declaredAbove(
  scopes: ReadonlyMap<number, Scope>,
  source: ReadonlyMap<string, string>,
  scopeId: number,
): {
  readonly names: ReadonlySet<string>;
  readonly mode: ColorScheme | undefined;
  readonly ring: boolean;
} {
  const names = new Set<string>();
  let ring = false;
  let mode: ColorScheme | undefined;
  for (let at = scopes.get(scopeId); at !== undefined; at = scopes.get(at.update.parentScopeId)) {
    for (const name of Object.keys(at.update.variables)) names.add(name);
    for (const name of Object.keys(at.update.dark ?? {})) names.add(name);
    mode ??= modeOf(at.update.variables);
    ring ||=
      colorOf(RING, { ...at.update.variables, ...at.update.dark }, source, false) !== undefined;
  }
  return { names, mode, ring };
}

/**
 * The theme variables asked for by name, with those `declarations` refer to, as `compiled` has them.
 * Nothing is read from `compiled` before the first name.
 */
function themeReads(
  compiled: (names: readonly string[]) => Variables,
  declarations: () => readonly Variables[],
): {
  readonly values: () => Variables;
  /** Whether a name is new, or none were given because `compiled` changed. */
  readonly add: (names: readonly string[]) => boolean;
  /** Whether the values changed. */
  readonly refresh: () => boolean;
} {
  const asked = new Set<string>();
  let values: Variables = {};
  let read = "{}";
  return {
    values: () => values,
    add: (names) => {
      const before = asked.size;
      for (const name of names) asked.add(name);
      return names.length === 0 || asked.size > before;
    },
    refresh: () => {
      if (asked.size === 0) return false;
      const names = new Set(asked);
      for (const value of declarations().flatMap((variables) => Object.values(variables))) {
        for (const [, name = ""] of value.matchAll(REFERENCE)) names.add(name);
      }
      const next = compiled([...names]);
      const text = JSON.stringify(next);
      if (text === read) return false;
      values = next;
      read = text;
      return true;
    },
  };
}

/**
 * The following tokens of a place that declares `declared`: each takes its source's color there,
 * unless `declared` or the application's `@theme` names the token itself. A value that is the
 * library's own, as `componentThemeCss()` writes it, names nothing.
 */
function followers(source: ReadonlyMap<string, string>) {
  const own = (name: (typeof FOLLOWING_TOKENS)[number][number]): boolean => {
    const value = source.get(name);
    return (
      value !== undefined &&
      value !== DEFAULT_COMPONENT_THEME[name] &&
      value !== LIGHT_COMPONENT_THEME[name]
    );
  };
  return (declared: Variables, fromSource = false, above?: ReadonlySet<string>): Variables =>
    Object.fromEntries(
      FOLLOWING_TOKENS.flatMap(([name, from]) => {
        const named = own(name) && source.get(name) !== `var(${from})`;
        const set = declared[from] ?? (fromSource && own(from) ? source.get(from) : undefined);
        if (
          set === undefined ||
          named ||
          above?.has(name) === true ||
          declared[name] !== undefined
        ) {
          return [];
        }
        // The root's variables do not reach the `@theme` names a `var()` may lead through.
        return [[name, colorOf(from, declared, source, fromSource) ?? set]];
      }),
    );
}

/**
 * The text color a ring set by `variables` takes, unless one is declared there or by the
 * application in either scheme.
 */
function ringTexts(
  source: ReadonlyMap<string, string>,
  application: (scheme: ColorScheme) => Variables,
): (variables: Variables, compiled: boolean) => Variables {
  const authored =
    source.has(RING_TEXT) || RING_TEXT in application("dark") || RING_TEXT in application("light");
  return (variables, compiled) => {
    if (authored || RING_TEXT in variables) return {};
    const ring = colorOf(RING, variables, source, compiled);
    const text = ring === undefined ? null : readableTextOn(ring);
    return text === null ? {} : { [RING_TEXT]: text };
  };
}

/** The engine paints selected text from the root scope, which compiled classes never reach. */
function selectionOf(source: ReadonlyMap<string, string>): Variables {
  return Object.fromEntries(
    ["--color-selection", "--color-selection-foreground"].flatMap((name) => {
      const value = source.get(name);
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/**
 * The text color for a ring that 16 colours draw as another one, whoever named that text: what
 * reads on the authored ring need not read on the entry it falls to.
 */
function drawnRingText(variables: Variables, source: ReadonlyMap<string, string>): Variables {
  const ring = variables[RING] === undefined ? undefined : colorOf(RING, variables, source, true);
  const drawn = ring === undefined ? null : ansi16Drawn(ring);
  const text = drawn === null ? null : readableTextOn(drawn);
  return text === null ? {} : { [RING_TEXT]: text };
}

/** The component tokens of `scheme` that an `@theme` source leaves to the defaults. */
function schemeTokens(
  declared: ReadonlyMap<string, string>,
): (scheme: ColorScheme) => readonly [string, string][] {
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
 * scheme; it and `rootVariables` are declared at the root. A ring color set without its text color
 * gets black or white text, since the default text suits only the default ring.
 *
 * Class programs carry the theme variables they read; `declare` names those read otherwise. The
 * root scope then declares their values from `themeValues`, below everything else.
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
  themeValues: (names: readonly string[]) => Variables = () => ({}),
): ThemeColorSource & {
  /** `sixteen`: the terminal draws 16 colours. */
  readonly follow: (scheme: ColorScheme, sixteen?: boolean) => void;
  readonly apply: (update: ThemeScopeUpdate) => void;
  readonly release: (scopeId: number) => void;
  /** Declares the theme variables among `names`; without names, reads `compiled` again. */
  readonly declare: (names: readonly string[]) => void;
} {
  const source = declarationsOf(theme);
  const tokens = schemeTokens(source);
  const follow = followers(source);
  const ringText = ringTexts(source, application);
  const selection = selectionOf(source);
  const scopes = new Map<number, Scope>();
  // The compiled defaults are the dark set, so a dark start declares only the application's own.
  let rootScheme: ColorScheme = "dark";
  let sixteenColors = false;
  const declaredBy = (scheme: ColorScheme): Record<string, string> => ({
    ...(scheme === "dark" ? {} : Object.fromEntries(tokens(scheme))),
    ...selection,
    ...application(scheme),
    ...ringText(application(scheme), true),
    ...follow(application(scheme), true),
    ...rootVariables,
    ...(sixteenColors
      ? drawnRingText(
          { ...Object.fromEntries(tokens(scheme)), ...application(scheme), ...rootVariables },
          source,
        )
      : {}),
  });
  const rootOf = (scheme: ColorScheme): Record<string, string> => ({
    ...themed.values(),
    ...declaredBy(scheme),
  });
  const themed = themeReads(themeValues, () => [
    declaredBy(rootScheme),
    ...Array.from(scopes.values(), ({ update }) => variablesOf(update)),
  ]);
  const first = rootOf(rootScheme);
  if (Object.keys(first).length > 0) target.set(ROOT_SCOPE, ROOT_SCOPE, first);

  const variablesOf = ({
    variables,
    dark,
    parentScopeId,
  }: ThemeScopeUpdate): Record<string, string> => {
    const own = modeOf(variables);
    const above = declaredAbove(scopes, source, parentScopeId);
    const declared = { ...variables, ...((own ?? above.mode ?? rootScheme) === "dark" && dark) };
    const textAbove = above.names.has(RING_TEXT);
    const ownRingText = textAbove ? {} : ringText(declared, false);
    // A provider that names a source changes what follows it here, unless one above named the follower.
    const followed = follow(declared, false, above.names);
    if (own === undefined) return { ...followed, ...declared, ...ownRingText };
    const keepsRingText = textAbove || above.ring;
    const inherited = [...tokens(own), ...Object.entries(application(own))].filter(
      ([name]) => !above.names.has(name) && !(keepsRingText && name === RING_TEXT),
    );
    return {
      ...Object.fromEntries(inherited),
      ...(keepsRingText ? {} : ringText(application(own), true)),
      ...follow(application(own), true, above.names),
      ...followed,
      ...declared,
      ...ownRingText,
    };
  };
  const send = (scope: Scope, always: boolean): void => {
    const { scopeId, parentScopeId } = scope.update;
    const own = variablesOf(scope.update);
    const variables = sixteenColors ? { ...own, ...drawnRingText(own, source) } : own;
    scope.values = variables;
    const sent = JSON.stringify(variables);
    if (!always && sent === scope.sent) return;
    scope.sent = sent;
    target.set(scopeId, parentScopeId, variables);
  };
  const refreshThemed = (): void => {
    if (themed.refresh()) target.set(ROOT_SCOPE, ROOT_SCOPE, rootOf(rootScheme));
  };

  const colors = colorReads(scopes, () => rootScheme, { declaredBy, source, tokens, themeValues });
  return {
    ...colors.source,
    follow: (scheme, sixteen = false) => {
      if (scheme === rootScheme && sixteen === sixteenColors) return;
      rootScheme = scheme;
      sixteenColors = sixteen;
      target.set(ROOT_SCOPE, ROOT_SCOPE, rootOf(scheme));
      for (const scope of scopes.values()) send(scope, false);
      refreshThemed();
      colors.changed();
    },
    apply: (update) => {
      const scope: Scope = { update, sent: "", values: {} };
      scopes.set(update.scopeId, scope);
      send(scope, true);
      // A provider that starts or stops declaring a token changes what its descendants may default.
      for (const other of scopes.values()) if (other !== scope) send(other, false);
      refreshThemed();
      colors.changed();
    },
    release: (scopeId) => {
      scopes.delete(scopeId);
      target.remove(scopeId);
      colors.changed();
    },
    declare: (names) => {
      if (themed.add(names)) refreshThemed();
    },
  };
}

/** The theme values as a component reads them, and the telling of those who did that they changed. */
function colorReads(
  scopes: ReadonlyMap<number, Scope>,
  rootScheme: () => ColorScheme,
  root: {
    readonly declaredBy: (scheme: ColorScheme) => Variables;
    /** What the application's `@theme` source declares. */
    readonly source: ReadonlyMap<string, string>;
    readonly tokens: (scheme: ColorScheme) => readonly [string, string][];
    readonly themeValues: (names: readonly string[]) => Variables;
  },
): { readonly source: ThemeColorSource; readonly changed: () => void } {
  const listeners = new Set<() => void>();
  // The root's declarations of each scheme, kept for reads.
  const roots = new Map<ColorScheme, Variables>();
  const lookup = (scopeId: number, name: string): string | undefined => {
    for (let at = scopes.get(scopeId); at !== undefined; at = scopes.get(at.update.parentScopeId)) {
      const value = at.values[name];
      if (value !== undefined) return value;
    }
    const scheme = rootScheme();
    let declared = roots.get(scheme);
    if (declared === undefined) {
      // The compiled defaults are the dark set, which the root does not declare again.
      const defaults = Object.fromEntries(root.tokens(scheme));
      declared = { ...defaults, ...Object.fromEntries(root.source), ...root.declaredBy(scheme) };
      roots.set(scheme, declared);
    }
    // Tailwind's palette and the like are only in the compiled sheet.
    return declared[name] ?? root.themeValues([name])[name];
  };
  const read = (scopeId: number, name: string, depth = 0): string | undefined => {
    // The bound ends a cycle.
    if (depth > 8) return undefined;
    return lookup(scopeId, name)?.replaceAll(
      VAR_CALL,
      (_call, inner: string, fallback: string | undefined) =>
        read(scopeId, inner, depth + 1) ?? fallback?.trim() ?? "",
    );
  };
  return {
    source: {
      read,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    changed: () => {
      // The root's declarations are kept for reads, and a change may be theirs.
      roots.clear();
      for (const listener of listeners) listener();
    },
  };
}

function modeOf(variables: Readonly<Record<string, string>>): ColorScheme | undefined {
  const mode = variables[SCHEME_VARIABLE];
  return mode === "dark" || mode === "light" ? mode : undefined;
}
