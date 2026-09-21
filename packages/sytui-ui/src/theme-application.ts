import type { ComposedClassName } from "@sytui/jsx";

import { UI_THEME_CLASS_NAMES, type UIThemeRecipeName } from "./theme-model.ts";

/** Whether a class-name helper contributes the catalogue's semantic paint. */
export interface UIThemeClassNameOptions {
  readonly paint?: boolean;
  readonly source?: string;
}

/**
 * Compose a catalogue class name while explicitly allowing callers to opt out
 * of catalogue paint. A caller-supplied source class remains available in
 * either mode, so layout or interaction utilities can be kept independently.
 */
export function uiThemeClassName(
  name: UIThemeRecipeName,
  options: UIThemeClassNameOptions = {},
): ComposedClassName | undefined {
  return mergeUIClassName(
    options.paint === false ? undefined : UI_THEME_CLASS_NAMES[name],
    options.source,
  );
}

/** Compose a catalogue default with caller-owned Tailwind-like utilities. */
export function mergeUIClassName(
  defaults: string | undefined,
  source: string | undefined,
): ComposedClassName | undefined;
export function mergeUIClassName(
  defaults: string | undefined,
  source: string | undefined,
): unknown {
  const defaultValue = defaults?.trim() ?? "";
  const sourceValue = source?.trim() ?? "";
  if (defaultValue.length === 0) {
    if (sourceValue.length === 0) return undefined;
    return sourceValue;
  }
  if (sourceValue.length === 0) return defaultValue;
  return [defaultValue, sourceValue].join(" ");
}

/** Keep interactive state cues without inheriting a recipe's fixed geometry. */
export function uiThemeStateClassName(name: UIThemeRecipeName): string | undefined {
  return joinThemeUtilities(name, (utility) => utility.includes(":"));
}

/** Keep recipe paint while letting collection layout stay cell-size aware. */
export interface UIThemePaintClassNameOptions {
  readonly background?: boolean;
}

export function uiThemePaintClassName(
  name: UIThemeRecipeName,
  options: UIThemePaintClassNameOptions = {},
): string | undefined {
  return joinThemeUtilities(
    name,
    (utility) =>
      utility.includes(":") ||
      /^(?:fg-|bg-|border-)/u.test(utility) ||
      /^(?:bold|dim|italic|underline)$/u.test(utility),
    options.background !== false,
  );
}

function joinThemeUtilities(
  name: UIThemeRecipeName,
  include: (utility: string) => boolean,
  includeBackground = true,
): string | undefined {
  const utilities = UI_THEME_CLASS_NAMES[name]
    .split(" ")
    .filter((utility) => include(utility) && (includeBackground || !utility.startsWith("bg-")))
    .join(" ");
  return utilities.length === 0 ? undefined : utilities;
}
