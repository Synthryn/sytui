import { DEFAULT_THEME } from "./core/index.ts";
import { SytuiAppError } from "./errors.ts";

const MISSING_THEME_TOKEN_ERRORS = new WeakMap<object, SytuiAppError>();

/** Names come exclusively from the fixed default vocabulary, never theme values. */
export function createMissingThemeTokensError(names: readonly string[]): SytuiAppError {
  const error = Object.freeze(
    new SytuiAppError({
      code: "SYTUI_APP_RENDER_FAILURE",
      message: `theme is missing required semantic tokens: ${names.join(", ")}`,
      remedy: "start from a built-in UI theme preset and override its token values",
    }),
  );
  MISSING_THEME_TOKEN_ERRORS.set(error, error);
  return error;
}

/** Throws the diagnostic when a resolved theme lacks a semantic token the default vocabulary needs. */
export function assertThemeTokens(theme: {
  readonly tokens: object;
  readonly tokenAliases: object;
}): void {
  const missing = Object.keys(DEFAULT_THEME.tokens).filter(
    (name) =>
      // `default` is a terminal literal, not a theme token every theme needs to declare.
      name !== "default" &&
      !Object.hasOwn(theme.tokens, name) &&
      !Object.hasOwn(theme.tokenAliases, name),
  );
  if (missing.length > 0) throw createMissingThemeTokensError(missing);
}

/** Preserve only our immutable diagnostic, never caller-authored lookalikes. */
export function readMissingThemeTokensError(cause: unknown): SytuiAppError | null {
  return typeof cause === "object" && cause !== null
    ? (MISSING_THEME_TOKEN_ERRORS.get(cause) ?? null)
    : null;
}
