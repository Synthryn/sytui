// Default classNames use only these tokens. They show focus without `ring-*`/`outline-*`, which paint
// outside the border box and would overlap the neighbours of a tight toolbar.
export const COMPONENT_TOKENS = [
  "background",
  "foreground",
  "card",
  "primary",
  "primary-foreground",
  "accent",
  "accent-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "border",
  "ring",
  "destructive",
  "destructive-foreground",
  "success",
  "scrim",
] as const;

export type ComponentToken = (typeof COMPONENT_TOKENS)[number];

export const DEFAULT_COMPONENT_THEME: Readonly<Record<`--color-${ComponentToken}`, string>> =
  Object.freeze({
    "--color-background": "#18181b",
    "--color-foreground": "#f4f4f5",
    "--color-card": "#222226",
    "--color-primary": "#5b5bf0",
    "--color-primary-foreground": "#ffffff",
    "--color-accent": "#2d2c63",
    "--color-accent-foreground": "#f4f4f5",
    "--color-secondary": "#34343a",
    "--color-secondary-foreground": "#f4f4f5",
    "--color-muted": "#2a2a2f",
    "--color-muted-foreground": "#b4b4bd",
    "--color-border": "#71717a",
    "--color-ring": "#a5b4fc",
    "--color-destructive": "#f87171",
    "--color-destructive-foreground": "#18181b",
    "--color-success": "#4ade80",
    "--color-scrim": "#000000cc",
  });

/** The defaults on a light terminal background; a token the application declares keeps its own value. */
export const LIGHT_COMPONENT_THEME: Readonly<Record<`--color-${ComponentToken}`, string>> =
  Object.freeze({
    "--color-background": "#e4e4ea",
    "--color-foreground": "#18181b",
    "--color-card": "#ffffff",
    "--color-primary": "#4338ca",
    "--color-primary-foreground": "#ffffff",
    "--color-accent": "#c7d0ff",
    "--color-accent-foreground": "#18181b",
    "--color-secondary": "#c4c4ce",
    "--color-secondary-foreground": "#18181b",
    "--color-muted": "#d0d0da",
    "--color-muted-foreground": "#4f4f5a",
    "--color-border": "#85858f",
    "--color-ring": "#4338ca",
    "--color-destructive": "#b91c1c",
    "--color-destructive-foreground": "#ffffff",
    "--color-success": "#166534",
    "--color-scrim": "#000000cc",
  });

export function componentThemeCss(
  overrides: Readonly<Partial<Record<`--color-${ComponentToken}`, string>>> = {},
): string {
  const values = { ...DEFAULT_COMPONENT_THEME, ...overrides };
  const lines = Object.entries(values).map(([name, value]) => `  ${name}: ${value};`);
  return `@theme {\n${lines.join("\n")}\n}`;
}
