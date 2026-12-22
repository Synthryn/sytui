import { DEFAULT_THEME } from "./core/style-theme.ts";
import { SytuiAppError } from "./errors.ts";

const MISSING_THEME_TOKEN_ERRORS = new WeakMap<object, SytuiAppError>();

/** The message may name only tokens from the default vocabulary, never caller-supplied values. */
function createMissingThemeTokensError(names: readonly string[]): SytuiAppError {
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

export function assertThemeTokens(theme: {
  readonly tokens: object;
  readonly tokenAliases: object;
}): void {
  const missing = Object.keys(DEFAULT_THEME.tokens).filter(
    (name) =>
      // `default` is a terminal literal, not a token every theme must declare.
      name !== "default" &&
      !Object.hasOwn(theme.tokens, name) &&
      !Object.hasOwn(theme.tokenAliases, name),
  );
  if (missing.length > 0) throw createMissingThemeTokensError(missing);
}

/** Matches by identity, so a caller-built lookalike is never passed through. */
export function readMissingThemeTokensError(cause: unknown): SytuiAppError | null {
  return typeof cause === "object" && cause !== null
    ? (MISSING_THEME_TOKEN_ERRORS.get(cause) ?? null)
    : null;
}
