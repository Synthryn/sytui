/** Theme scope `0` is the session root; `ThemeProvider` scopes start at `1`. */
export const ROOT_THEME_SCOPE_ID = 0;

/** Bounds mirrored from the native theme scope store. */
export const THEME_SCOPE_LIMITS = {
  variables: 512,
  nameBytes: 128,
  valueBytes: 8192,
  scopeIdMax: 0xffff_ffff,
} as const;

export type ThemeVariables = Readonly<Record<string, string>>;

/** The native update a provider emits: complete variable set plus parent. */
export interface ThemeScopeUpdate {
  readonly scopeId: number;
  readonly variables: ThemeVariables;
  readonly parentScopeId: number;
}

/** What the native session must offer a `ThemeProvider`; wired by the integrator. */
export interface ThemeScopeHost {
  /** Reserve a never-reused nonzero scope identity. Must be side-effect free natively. */
  allocateScopeId(): number;
  /** Create or update a scope; called with the parent already applied. */
  applyScope(update: ThemeScopeUpdate): void;
  /** Remove a scope; called after every descendant scope was released. */
  releaseScope(scopeId: number): void;
}

export interface ThemeScopeSink {
  apply(update: ThemeScopeUpdate): void;
  release(scopeId: number): void;
}

/** A host that allocates monotonic ids and forwards updates to `sink`. */
export function createThemeScopeHost(sink: ThemeScopeSink): ThemeScopeHost {
  let next = ROOT_THEME_SCOPE_ID;
  return {
    allocateScopeId() {
      if (next >= THEME_SCOPE_LIMITS.scopeIdMax) throw new RangeError("theme scope ids exhausted");
      next += 1;
      return next;
    },
    applyScope: (update) => sink.apply(update),
    releaseScope: (scopeId) => sink.release(scopeId),
  };
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

const NAME_FORBIDDEN = /[\s\p{Cc}(),]/u;

/**
 * Validate a variable map against the native bounds and return it with sorted
 * keys, so equal maps are structurally and textually identical.
 */
export function normalizeThemeVariables(variables: ThemeVariables): ThemeVariables {
  const names = Object.keys(variables).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (names.length > THEME_SCOPE_LIMITS.variables) {
    throw new RangeError(
      `theme scope declares more than ${THEME_SCOPE_LIMITS.variables} variables`,
    );
  }
  const normalized: Record<string, string> = {};
  for (const name of names) {
    const value = variables[name];
    if (
      !name.startsWith("--") ||
      name.length === 2 ||
      utf8Length(name) > THEME_SCOPE_LIMITS.nameBytes ||
      NAME_FORBIDDEN.test(name)
    ) {
      throw new TypeError(`invalid theme variable name: ${JSON.stringify(name)}`);
    }
    if (typeof value !== "string" || value.includes("\0")) {
      throw new TypeError(`invalid theme variable value for ${name}`);
    }
    if (utf8Length(value) > THEME_SCOPE_LIMITS.valueBytes) {
      throw new RangeError(`theme variable ${name} exceeds ${THEME_SCOPE_LIMITS.valueBytes} bytes`);
    }
    normalized[name] = value;
  }
  return Object.freeze(normalized);
}

/** Textual identity of a normalized variable map. */
export function themeVariablesSignature(variables: ThemeVariables): string {
  return JSON.stringify(Object.entries(variables));
}
