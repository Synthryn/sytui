import { readableTextOn } from "../../core/style-contrast.ts";

// Default classNames use only these tokens. They show focus without `ring-*`/`outline-*`, which paint
// outside the border box and would overlap the neighbours of a tight toolbar.
export const COMPONENT_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "accent",
  "accent-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "border",
  "input",
  "ring",
  "ring-foreground",
  "hover",
  "destructive",
  "destructive-foreground",
  "success",
  "scrim",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
] as const;

export type ComponentToken = (typeof COMPONENT_TOKENS)[number];

export const DEFAULT_COMPONENT_THEME: Readonly<Record<`--color-${ComponentToken}`, string>> =
  Object.freeze({
    "--color-background": "#18181b",
    "--color-foreground": "#f4f4f5",
    "--color-card": "#222226",
    "--color-card-foreground": "#f4f4f5",
    "--color-popover": "#222226",
    "--color-popover-foreground": "#f4f4f5",
    "--color-primary": "#5b5bf0",
    "--color-primary-foreground": "#ffffff",
    "--color-accent": "#2d2c63",
    "--color-accent-foreground": "#f4f4f5",
    "--color-secondary": "#34343a",
    "--color-secondary-foreground": "#f4f4f5",
    "--color-muted": "#2a2a2f",
    "--color-muted-foreground": "#b4b4bd",
    "--color-border": "#71717a",
    "--color-input": "#71717a",
    "--color-ring": "#a5b4fc",
    "--color-ring-foreground": "#18181b",
    "--color-hover": "#4a4a54",
    "--color-destructive": "#f87171",
    "--color-destructive-foreground": "#18181b",
    "--color-success": "#4ade80",
    "--color-scrim": "#000000cc",
    "--color-chart-1": "#5b5bf0",
    "--color-chart-2": "#4ade80",
    "--color-chart-3": "#fbbf24",
    "--color-chart-4": "#c084fc",
    "--color-chart-5": "#f87171",
    "--color-sidebar": "#222226",
    "--color-sidebar-foreground": "#f4f4f5",
    "--color-sidebar-primary": "#5b5bf0",
    "--color-sidebar-primary-foreground": "#ffffff",
    "--color-sidebar-accent": "#2d2c63",
    "--color-sidebar-accent-foreground": "#f4f4f5",
    "--color-sidebar-border": "#71717a",
    "--color-sidebar-ring": "#a5b4fc",
  });

/** The defaults on a light terminal background; a token the application declares keeps its own value. */
export const LIGHT_COMPONENT_THEME: Readonly<Record<`--color-${ComponentToken}`, string>> =
  Object.freeze({
    "--color-background": "#e4e4ea",
    "--color-foreground": "#18181b",
    "--color-card": "#ffffff",
    "--color-card-foreground": "#18181b",
    "--color-popover": "#ffffff",
    "--color-popover-foreground": "#18181b",
    "--color-primary": "#4338ca",
    "--color-primary-foreground": "#ffffff",
    "--color-accent": "#c7d0ff",
    "--color-accent-foreground": "#18181b",
    "--color-secondary": "#c4c4ce",
    "--color-secondary-foreground": "#18181b",
    "--color-muted": "#d0d0da",
    "--color-muted-foreground": "#4f4f5a",
    "--color-border": "#81818b",
    "--color-input": "#81818b",
    "--color-ring": "#2461e6",
    "--color-ring-foreground": "#ffffff",
    "--color-hover": "#acacba",
    "--color-destructive": "#b91c1c",
    "--color-destructive-foreground": "#ffffff",
    "--color-success": "#166534",
    "--color-scrim": "#000000cc",
    "--color-chart-1": "#4338ca",
    "--color-chart-2": "#166534",
    "--color-chart-3": "#b45309",
    "--color-chart-4": "#7e22ce",
    "--color-chart-5": "#b91c1c",
    "--color-sidebar": "#ffffff",
    "--color-sidebar-foreground": "#18181b",
    "--color-sidebar-primary": "#4338ca",
    "--color-sidebar-primary-foreground": "#ffffff",
    "--color-sidebar-accent": "#c7d0ff",
    "--color-sidebar-accent-foreground": "#18181b",
    "--color-sidebar-border": "#81818b",
    "--color-sidebar-ring": "#2461e6",
  });

/** The non-color defaults every `@theme` starts from: shadcn's radius and one set of motion. */
const SHAPE_AND_MOTION_THEME: Readonly<Record<`--${string}`, string>> = Object.freeze({
  "--radius": "0.625rem",
  "--default-transition-duration": "100ms",
  "--default-transition-timing-function": "cubic-bezier(0, 0, 0.2, 1)",
  "--ease-enter": "cubic-bezier(0, 0, 0.2, 1)",
  "--ease-exit": "cubic-bezier(0.4, 0, 1, 1)",
  "--ease-move": "cubic-bezier(0.4, 0, 0.2, 1)",
  "--motion-popup-in": "150ms",
  "--motion-popup-out": "100ms",
  "--motion-dialog-in": "200ms",
  "--motion-dialog-out": "150ms",
  "--motion-expand": "200ms",
  "--motion-spinner-frame": "80ms",
  "--motion-pulse": "2000ms",
});

export function componentThemeCss(
  overrides: Readonly<Partial<Record<`--color-${ComponentToken}`, string>>> = {},
): string {
  const ring = overrides["--color-ring"];
  const ringText = ring === undefined ? null : readableTextOn(ring);
  const values = {
    ...DEFAULT_COMPONENT_THEME,
    ...SHAPE_AND_MOTION_THEME,
    ...(ringText === null ? {} : { "--color-ring-foreground": ringText }),
    ...overrides,
  };
  const lines = Object.entries(values).map(([name, value]) => `  ${name}: ${value};`);
  return `@theme {\n${lines.join("\n")}\n}`;
}
