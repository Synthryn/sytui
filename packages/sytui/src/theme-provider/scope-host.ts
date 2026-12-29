import { Buffer } from "node:buffer";

import { SytuiAppError } from "../errors.ts";

/** Theme scope `0` is the session root; `ThemeProvider` scopes start at `1`. */
export const ROOT_THEME_SCOPE_ID = 0;

/** Bounds mirrored from the native theme scope store, whose counts include the root scope. */
export const THEME_SCOPE_LIMITS = {
  /** Providers inside one another. */
  depth: 31,
  /** Providers mounted at once. */
  scopes: 1023,
  variables: 512,
  nameBytes: 128,
  valueBytes: 8192,
  scopeIdMax: 0xffff_ffff,
} as const;

export function themeScopeLimitError(): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_RENDER_FAILURE",
    message: `too many ThemeProvider scopes: they nest at most ${THEME_SCOPE_LIMITS.depth} deep, and at most ${THEME_SCOPE_LIMITS.scopes + 1} theme scopes, the root among them, exist at once`,
    remedy: "use one ThemeProvider around the part that differs instead of one per item",
  });
}

export type ThemeVariables = Readonly<Record<string, string>>;

/**
 * How padding, margin and gap round a part of a cell: `up` takes the nearest cell and keeps at
 * least one for any non-zero length, `nearest` lets less than half a cell be none, `floor` keeps
 * whole cells only.
 */
export type SpacingDensity = "floor" | "nearest" | "up";

const DENSITIES: ReadonlySet<string> = new Set<SpacingDensity>(["floor", "nearest", "up"]);

export interface ThemeScopeUpdate {
  readonly scopeId: number;
  /** The complete set, not a delta. */
  readonly variables: ThemeVariables;
  readonly parentScopeId: number;
  /** Declared over `variables` while the dark scheme is in force. */
  readonly dark?: ThemeVariables;
}

export interface ThemeScopeHost {
  /** Returns a nonzero id that is never reused. Runs during render, so no native side effects. */
  allocateScopeId(): number;
  /** Create or update a scope; its parent has already been applied. */
  applyScope(update: ThemeScopeUpdate): void;
  /** Called after every descendant scope was released. */
  releaseScope(scopeId: number): void;
}

export interface ThemeScopeSink {
  apply(update: ThemeScopeUpdate): void;
  release(scopeId: number): void;
}

export function createThemeScopeHost(sink: ThemeScopeSink): ThemeScopeHost {
  let next = ROOT_THEME_SCOPE_ID;
  const live = new Set<number>();
  return {
    allocateScopeId() {
      if (next >= THEME_SCOPE_LIMITS.scopeIdMax) throw new RangeError("theme scope ids exhausted");
      next += 1;
      return next;
    },
    applyScope: (update) => {
      if (!live.has(update.scopeId)) {
        if (live.size >= THEME_SCOPE_LIMITS.scopes) throw themeScopeLimitError();
        live.add(update.scopeId);
      }
      sink.apply(update);
    },
    releaseScope: (scopeId) => {
      // A scope refused above was never sent to the native store.
      if (live.delete(scopeId)) sink.release(scopeId);
    },
  };
}

const NAME_FORBIDDEN = /[\s\p{Cc}(),]/u;

export function isThemeVariableName(name: string): boolean {
  return (
    name.startsWith("--") &&
    name.length > 2 &&
    Buffer.byteLength(name) <= THEME_SCOPE_LIMITS.nameBytes &&
    !NAME_FORBIDDEN.test(name)
  );
}

/**
 * Validate a variable map against the native bounds and return it with sorted
 * keys, so equal maps serialize identically.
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
    if (!isThemeVariableName(name)) {
      throw new TypeError(`invalid theme variable name: ${JSON.stringify(name)}`);
    }
    if (typeof value !== "string" || value.includes("\0")) {
      throw new TypeError(`invalid theme variable value for ${name}`);
    }
    if (Buffer.byteLength(value) > THEME_SCOPE_LIMITS.valueBytes) {
      throw new RangeError(`theme variable ${name} exceeds ${THEME_SCOPE_LIMITS.valueBytes} bytes`);
    }
    if (name === "--density" && !value.includes("var(") && !DENSITIES.has(value.trim())) {
      throw new TypeError(
        `invalid theme variable value for --density: ${JSON.stringify(value)} is not "floor", "nearest" or "up"`,
      );
    }
    normalized[name] = value;
  }
  return Object.freeze(normalized);
}

export function themeVariablesSignature(variables: ThemeVariables): string {
  return JSON.stringify(Object.entries(variables));
}
