import { environmentPreferences } from "../env/preferences.ts";
import { DEFAULT_LOCALE } from "../components/shared/i18n.ts";
import type { SytuiConfig, SytuiProfileConfig, SytuiResolvedConfig } from "./types.ts";
import {
  configError,
  LAYOUT_GRIDS,
  LOG_LEVELS,
  oneOf,
  TEXT_FONTS,
  validateConfig,
} from "./validate.ts";
import type { Environment } from "../env/env.ts";
import type { SytuiMultiplexer } from "../react/index.ts";

function profileOf(layer: SytuiConfig): SytuiProfileConfig | undefined {
  return typeof layer.profile === "boolean" ? { enabled: layer.profile } : layer.profile;
}

/** A profile object enables profiling unless it says `enabled: false`. */
function profileEnabled(layer: SytuiConfig): boolean | undefined {
  const profile = profileOf(layer);
  return profile === undefined ? undefined : (profile.enabled ?? true);
}

const DEFAULT_BUDGET_MS = 16;
const DEFAULT_COPY_HOSTS: readonly SytuiMultiplexer[] = Object.freeze(["rex", "herdr"]);

const SCRIPTS: Readonly<Record<string, string>> = { latin: "Latn", cyrillic: "Cyrl" };

/** A POSIX name (`sr_RS.UTF-8@latin`) as a BCP 47 tag (`sr-Latn-RS`); a BCP 47 tag is unchanged. */
function tagOfPosix(value: string): string {
  const [name = "", modifier] = value.split("@");
  const [language = "", ...rest] = name.replace(/\..*$/u, "").split("_");
  const script = modifier === undefined ? undefined : SCRIPTS[modifier];
  return [language, ...(script === undefined ? [] : [script]), ...rest].join("-");
}

/** The terminal environment's locale (`LC_ALL`, `LC_MESSAGES`, `LANG`, such as `de_DE.UTF-8`) as a BCP 47 tag, if it names one. */
export function localeFromSystem(
  env: Environment,
  platformLocale?: () => string,
): string | undefined {
  for (const name of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
    const value = env[name];
    if (value === undefined || value === "") continue;
    const tag = tagOfPosix(value);
    // "C" and "POSIX" mean no locale: stop, as the C library does.
    if (tag === "C" || tag === "POSIX") return undefined;
    try {
      return Intl.getCanonicalLocales(tag)[0];
    } catch (error: unknown) {
      if (error instanceof RangeError) return undefined;
      throw error;
    }
  }
  // Windows, and shells that set no variable: the platform knows the user's locale.
  return platformLocale?.();
}

/** `SYTUI_TEXT` and `SYTUI_LAYOUT`: what pixels do where graphics show them. */
function pixelsFromEnvironment(env: Environment): Pick<SytuiConfig, "text" | "layout"> {
  const text = env.SYTUI_TEXT;
  const layout = env.SYTUI_LAYOUT;
  return {
    ...(text === undefined || text === "" ? {} : { text: oneOf(text, "SYTUI_TEXT", TEXT_FONTS) }),
    ...(layout === undefined || layout === ""
      ? {}
      : { layout: oneOf(layout, "SYTUI_LAYOUT", LAYOUT_GRIDS) }),
  };
}

/**
 * The one-off `SYTUI_LOG`, `SYTUI_PROFILE`, `SYTUI_RENDERER`, `SYTUI_TEXT`, `SYTUI_LAYOUT`, `SYTUI_COLOR_SCHEME` and `SYTUI_LOCALE`
 * overrides as a config layer. `SYTUI_SCREEN_READER` selects the cell renderer, where all text is
 * terminal text. `NO_COLOR` selects it too unless `SYTUI_RENDERER` says otherwise: the
 * Kitty route would still rasterize the authored colours that `NO_COLOR` strips from the cells,
 * leaving a half-coloured frame (no fills, unreadable labels).
 */
export function configFromEnvironment(env: Environment): SytuiConfig {
  const layer: Record<string, unknown> = {};
  const log = env.SYTUI_LOG;
  if (log !== undefined && log !== "") {
    const separator = log.indexOf(",file=");
    const level = separator < 0 ? log : log.slice(0, separator);
    const file = separator < 0 ? undefined : log.slice(separator + 6);
    if (!(LOG_LEVELS as readonly string[]).includes(level)) {
      throw configError(
        "SYTUI_LOG",
        `expected <level>[,file=<path>] with level one of ${LOG_LEVELS.join(", ")}`,
      );
    }
    layer.logging = {
      level,
      ...(file === undefined || file === "" ? {} : { file }),
    };
  }
  const profile = env.SYTUI_PROFILE;
  if (profile !== undefined && profile !== "") {
    const normalized = profile.toLowerCase();
    if (["0", "false", "off"].includes(normalized)) layer.profile = { enabled: false };
    else if (["1", "true", "on"].includes(normalized)) layer.profile = { enabled: true };
    else if (profile.startsWith("file=") && profile.length > 5)
      layer.profile = { enabled: true, file: profile.slice(5) };
    else if (/^\d+(?:\.\d+)?$/u.test(profile) && Number(profile) > 0) {
      layer.profile = { enabled: true, budgetMs: Number(profile) };
    } else
      throw configError(
        "SYTUI_PROFILE",
        "expected 1, 0, a frame budget in milliseconds, or file=<path>",
      );
  }
  const tag = env.SYTUI_LOCALE;
  if (tag !== undefined && tag !== "") {
    try {
      layer.locale = Intl.getCanonicalLocales(tagOfPosix(tag))[0];
    } catch (cause: unknown) {
      throw configError("SYTUI_LOCALE", 'expected a BCP 47 language tag such as "de-DE"', cause);
    }
  }
  Object.assign(layer, pixelsFromEnvironment(env));
  const { colorScheme, ascii: screenReader } = environmentPreferences(env, configError);
  if (colorScheme !== undefined) layer.colorScheme = colorScheme;
  if (screenReader === true) layer.renderer = "cell";
  else if (env.SYTUI_RENDERER !== undefined && env.SYTUI_RENDERER !== "")
    layer.renderer = env.SYTUI_RENDERER;
  else if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") layer.renderer = "cell";
  try {
    return validateConfig(layer, "SYTUI_*");
  } catch (cause: unknown) {
    throw configError("SYTUI_RENDERER", 'expected one of "auto", "kitty", "cell"', cause);
  }
}

/** Merge per setting: `argument` > `env` > `file` > defaults. Layers are already validated. */
export function resolveConfig(layers: {
  readonly argument?: SytuiConfig;
  readonly env?: SytuiConfig;
  readonly file?: SytuiConfig;
  /** The terminal environment's locale: used when no layer sets one. */
  readonly system?: string;
}): SytuiResolvedConfig {
  const ordered = [layers.argument, layers.env, layers.file].filter(
    (layer): layer is SytuiConfig => layer !== undefined,
  );
  const pick = <T>(read: (layer: SytuiConfig) => T | undefined): T | undefined => {
    for (const layer of ordered) {
      const value = read(layer);
      if (value !== undefined) return value;
    }
    return undefined;
  };
  const theme = pick((layer) => layer.theme);
  const file = pick((layer) => layer.logging?.file);
  const colorDepth = pick((layer) => layer.colorDepth);
  const profileFile = pick((layer) => profileOf(layer)?.file);
  return {
    ...(theme === undefined ? {} : { theme }),
    logging: {
      level: pick((layer) => layer.logging?.level) ?? "off",
      ...(file === undefined ? {} : { file }),
    },
    profile: {
      enabled: pick(profileEnabled) ?? false,
      budgetMs:
        pick((layer) => profileOf(layer)?.budgetMs) ??
        pick((layer) => layer.frameBudgetMs) ??
        DEFAULT_BUDGET_MS,
      overlayKey: pick((layer) => profileOf(layer)?.overlayKey) ?? "f12",
      ...(profileFile === undefined ? {} : { file: profileFile }),
    },
    strictUtilities: pick((layer) => layer.strictUtilities) ?? false,
    renderer: pick((layer) => layer.renderer) ?? "auto",
    text: pick((layer) => layer.text) ?? "pixel",
    layout: pick((layer) => layer.layout) ?? "cells",
    ...(colorDepth === undefined ? {} : { colorDepth }),
    colorScheme: pick((layer) => layer.colorScheme) ?? "auto",
    frameBudgetMs: pick((layer) => layer.frameBudgetMs) ?? DEFAULT_BUDGET_MS,
    mouse: pick((layer) => layer.mouse) ?? "auto",
    locale: pick((layer) => layer.locale) ?? layers.system ?? DEFAULT_LOCALE,
    copyOnSelect: pick((layer) => layer.copyOnSelect) ?? "auto",
    copyHosts: pick((layer) => layer.copyHosts) ?? DEFAULT_COPY_HOSTS,
    notifications: pick((layer) => layer.notifications) ?? "auto",
    bell: pick((layer) => layer.bell) ?? true,
    openLinks: pick((layer) => layer.openLinks) ?? true,
    hyperlinks: pick((layer) => layer.hyperlinks) ?? "auto",
  };
}
