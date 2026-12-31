import { SytuiAppError } from "../errors.ts";
import { parseKeyChord } from "../profile/options.ts";
import type { SytuiTheme } from "../public-types.ts";
import type { SytuiConfig, SytuiLoggingConfig, SytuiProfileConfig } from "./types.ts";
import { isRecord } from "../runtime/guards.ts";

export const LOG_LEVELS = ["off", "error", "warn", "info", "debug", "trace"] as const;
const RENDERERS = ["auto", "kitty", "cell"] as const;
export const TEXT_FONTS = ["pixel", "terminal"] as const;
export const LAYOUT_GRIDS = ["cells", "pixels"] as const;
const COLOR_DEPTHS = ["monochrome", "ansi16", "ansi256", "truecolor"] as const;
const COLOR_SCHEMES = ["auto", "dark", "light"] as const;
const MOUSE_POLICIES = ["auto", "capture", "passthrough"] as const;
const AUTO = ["auto"] as const;
const NOTIFICATIONS = ["auto", "off", "bell", "osc99", "osc9", "osc777"] as const;
const COPY_HOSTS = ["cmux", "herdr", "rex", "screen", "tmux", "zellij"] as const;
const MAX_TEXT = 4096;

const CONFIG_KEYS = [
  "theme",
  "logging",
  "profile",
  "strictUtilities",
  "renderer",
  "text",
  "layout",
  "colorDepth",
  "colorScheme",
  "frameBudgetMs",
  "mouse",
  "locale",
  "copyOnSelect",
  "copyHosts",
  "notifications",
  "bell",
  "hyperlinks",
  "openLinks",
] as const;

export function configError(path: string, expected: string, cause?: unknown): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_CONFIG_INVALID",
    message: `${path}: ${expected}`,
    remedy: path.startsWith("SYTUI_")
      ? `correct or unset the ${path === "SYTUI_*" ? "SYTUI_ environment variable" : `${path} environment variable`}`
      : "correct this setting in sytui.config.* or in the options passed to run()",
    cause,
  });
}

/** A value that still has to be awaited; its own keys say nothing about the config. */
export function isPromise(value: unknown): boolean {
  return isRecord(value) && typeof value.then === "function";
}

// Full theme validation happens when the theme is resolved for a frame.
function isTheme(value: unknown): value is SytuiTheme {
  return isRecord(value);
}

function object(
  value: unknown,
  path: string,
  keys: readonly string[],
): Readonly<Record<string, unknown>> {
  if (isPromise(value)) throw configError(path, "got a promise; await it first");
  if (!isRecord(value)) throw configError(path, "expected an object");
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      throw configError(`${path}.${key}`, `unknown setting (known: ${keys.join(", ")})`);
    }
  }
  return value;
}

export function oneOf<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  const match = allowed.find((item) => item === value);
  if (match !== undefined) return match;
  throw configError(path, `expected one of ${allowed.map((item) => `"${item}"`).join(", ")}`);
}

function positive(value: unknown, path: string): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  throw configError(path, "expected a positive number");
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value === "boolean") return value;
  throw configError(path, "expected a boolean");
}

function text(value: unknown, path: string): string {
  if (typeof value === "string" && value.length > 0 && value.length <= MAX_TEXT) return value;
  throw configError(path, `expected a non-empty string of at most ${MAX_TEXT} characters`);
}

function locale(value: unknown, path: string): string {
  const source = text(value, path);
  try {
    return Intl.getCanonicalLocales(source)[0] ?? source;
  } catch (cause: unknown) {
    throw configError(path, 'expected a BCP 47 language tag such as "en-US" or "de-DE"', cause);
  }
}

function keyChord(value: unknown, path: string): string {
  const source = text(value, path);
  try {
    parseKeyChord(source);
  } catch (cause: unknown) {
    throw configError(path, 'expected a valid key chord such as "f12" or "ctrl+shift+p"', cause);
  }
  return source;
}

function theme(value: unknown, path: string): SytuiTheme {
  if (isPromise(value)) throw configError(path, "got a promise; await it first");
  if (!isTheme(value)) throw configError(path, "expected a theme object");
  return value;
}

/** Validate an authored config object; `root` prefixes error key paths. Unknown keys are errors. */
export function validateConfig(value: unknown, root = "config"): SytuiConfig {
  const input = object(value, root, CONFIG_KEYS);
  const out: { -readonly [K in keyof SytuiConfig]: SytuiConfig[K] } = {};
  if (input.theme !== undefined) out.theme = theme(input.theme, `${root}.theme`);
  if (input.logging !== undefined) {
    const logging = object(input.logging, `${root}.logging`, ["level", "file"]);
    const result: { -readonly [K in keyof SytuiLoggingConfig]: SytuiLoggingConfig[K] } = {};
    if (logging.level !== undefined)
      result.level = oneOf(logging.level, `${root}.logging.level`, LOG_LEVELS);
    if (logging.file !== undefined) result.file = text(logging.file, `${root}.logging.file`);
    out.logging = result;
  }
  if (typeof input.profile === "boolean") {
    out.profile = { enabled: input.profile };
  } else if (input.profile !== undefined) {
    const profile = object(input.profile, `${root}.profile`, [
      "enabled",
      "budgetMs",
      "overlayKey",
      "file",
    ]);
    const result: { -readonly [K in keyof SytuiProfileConfig]: SytuiProfileConfig[K] } = {};
    if (profile.enabled !== undefined)
      result.enabled = boolean(profile.enabled, `${root}.profile.enabled`);
    if (profile.budgetMs !== undefined)
      result.budgetMs = positive(profile.budgetMs, `${root}.profile.budgetMs`);
    if (profile.overlayKey !== undefined)
      result.overlayKey = keyChord(profile.overlayKey, `${root}.profile.overlayKey`);
    if (profile.file !== undefined) result.file = text(profile.file, `${root}.profile.file`);
    out.profile = result;
  }
  if (input.strictUtilities !== undefined)
    out.strictUtilities = boolean(input.strictUtilities, `${root}.strictUtilities`);
  if (input.renderer !== undefined)
    out.renderer = oneOf(input.renderer, `${root}.renderer`, RENDERERS);
  if (input.text !== undefined) out.text = oneOf(input.text, `${root}.text`, TEXT_FONTS);
  if (input.layout !== undefined) out.layout = oneOf(input.layout, `${root}.layout`, LAYOUT_GRIDS);
  if (input.colorDepth !== undefined)
    out.colorDepth = oneOf(input.colorDepth, `${root}.colorDepth`, COLOR_DEPTHS);
  if (input.colorScheme !== undefined)
    out.colorScheme = oneOf(input.colorScheme, `${root}.colorScheme`, COLOR_SCHEMES);
  if (input.frameBudgetMs !== undefined)
    out.frameBudgetMs = positive(input.frameBudgetMs, `${root}.frameBudgetMs`);
  if (input.mouse !== undefined) out.mouse = oneOf(input.mouse, `${root}.mouse`, MOUSE_POLICIES);
  if (input.locale !== undefined) out.locale = locale(input.locale, `${root}.locale`);
  if (input.copyOnSelect !== undefined) {
    out.copyOnSelect =
      typeof input.copyOnSelect === "boolean"
        ? input.copyOnSelect
        : oneOf(input.copyOnSelect, `${root}.copyOnSelect`, AUTO);
  }
  if (input.copyHosts !== undefined) {
    if (!Array.isArray(input.copyHosts)) {
      throw configError(`${root}.copyHosts`, "expected an array of multiplexer names");
    }
    out.copyHosts = input.copyHosts.map((host: unknown, index) =>
      oneOf(host, `${root}.copyHosts[${index}]`, COPY_HOSTS),
    );
  }
  if (input.hyperlinks !== undefined) {
    out.hyperlinks =
      typeof input.hyperlinks === "boolean"
        ? input.hyperlinks
        : oneOf(input.hyperlinks, `${root}.hyperlinks`, AUTO);
  }
  if (input.bell !== undefined) out.bell = boolean(input.bell, `${root}.bell`);
  if (input.openLinks !== undefined) out.openLinks = boolean(input.openLinks, `${root}.openLinks`);
  if (input.notifications !== undefined)
    out.notifications = oneOf(input.notifications, `${root}.notifications`, NOTIFICATIONS);
  return out;
}

/** The config-owned keys of a larger options object (`run()` options), validated. */
export function validateConfigArgument(options: object): SytuiConfig {
  const picked = Object.fromEntries(
    CONFIG_KEYS.flatMap((key) => {
      const value: unknown = Reflect.get(options, key);
      return value === undefined ? [] : [[key, value]];
    }),
  );
  return validateConfig(picked, "run options");
}
