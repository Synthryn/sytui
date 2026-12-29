import { DEFAULT_COMPONENT_THEME } from "@synthryn/sytui";

type ComponentTokenName = keyof typeof DEFAULT_COMPONENT_THEME;

/** Tokens that repeat another one, so an edit of `card` also changes popovers and the sidebar. */
const DERIVED = {
  "--color-card-foreground": "--color-foreground",
  "--color-popover": "--color-card",
  "--color-popover-foreground": "--color-foreground",
  "--color-input": "--color-border",
  "--color-chart-1": "--color-primary",
  "--color-chart-2": "--color-success",
  "--color-chart-5": "--color-destructive",
  "--color-sidebar": "--color-card",
  "--color-sidebar-foreground": "--color-foreground",
  "--color-sidebar-primary": "--color-primary",
  "--color-sidebar-primary-foreground": "--color-primary-foreground",
  "--color-sidebar-accent": "--color-accent",
  "--color-sidebar-accent-foreground": "--color-accent-foreground",
  "--color-sidebar-border": "--color-border",
  "--color-sidebar-ring": "--color-ring",
} as const satisfies Partial<Record<ComponentTokenName, ComponentTokenName>>;

/** The tokens a theme sets; the third and fourth chart colours keep the library's values. */
export type TokenName = Exclude<
  ComponentTokenName,
  keyof typeof DERIVED | "--color-chart-3" | "--color-chart-4"
>;

export type TokenSet = Readonly<Record<TokenName, string>>;

/** A theme with its derived tokens, as `ThemeProvider` and the export take it. */
export function completeTheme(
  tokens: TokenSet,
): Readonly<Partial<Record<ComponentTokenName, string>>> {
  const derived = Object.entries(DERIVED).map(([name, source]): [string, string] => [
    name,
    tokens[source],
  ]);
  return { ...tokens, ...Object.fromEntries(derived) };
}

export const THEME_IDS = [
  "dark",
  "light",
  "nord",
  "dracula",
  "gruvbox",
  "solarized-light",
  "high-contrast",
] as const;

export type ThemeMode = (typeof THEME_IDS)[number];

export interface ThemeInfo {
  readonly name: string;
  readonly scheme: "dark" | "light";
  readonly tokens: TokenSet;
}

/** Card and page differ in every theme, and every text pair meets WCAG AA. */
export const THEME_INFO: Readonly<Record<ThemeMode, ThemeInfo>> = {
  dark: {
    name: "Dark",
    scheme: "dark",
    tokens: {
      ...DEFAULT_COMPONENT_THEME,
      "--color-background": "#0a0a0c",
      "--color-foreground": "#f4f4f6",
      "--color-card": "#131317",
      "--color-primary": "#5b5bf0",
      "--color-primary-foreground": "#ffffff",
      "--color-accent": "#26263a",
      "--color-accent-foreground": "#f4f4f6",
      "--color-secondary": "#2a2a31",
      "--color-secondary-foreground": "#f4f4f6",
      "--color-muted": "#1e1e24",
      "--color-muted-foreground": "#a1a1ab",
      "--color-border": "#71717a",
      "--color-hover": "#383841",
      "--color-ring-foreground": "#0a0a0c",
    },
  },
  light: {
    name: "Light",
    scheme: "light",
    tokens: {
      "--color-background": "#fafafb",
      "--color-foreground": "#18181b",
      "--color-card": "#ffffff",
      "--color-primary": "#4f46e5",
      "--color-primary-foreground": "#ffffff",
      "--color-accent": "#e4e7ff",
      "--color-accent-foreground": "#18181b",
      "--color-selection": "#c3ccff",
      "--color-selection-foreground": "#18181b",
      "--color-secondary": "#e8e8ed",
      "--color-secondary-foreground": "#18181b",
      "--color-muted": "#f1f1f4",
      "--color-muted-foreground": "#5b5b66",
      "--color-border": "#85858f",
      "--color-ring": "#18181b",
      "--color-destructive": "#c81e1e",
      "--color-destructive-foreground": "#ffffff",
      "--color-success": "#15703a",
      "--color-warning": "#b45309",
      "--color-scrim": DEFAULT_COMPONENT_THEME["--color-scrim"],
      "--color-hover": "#d7d7df",
      "--color-ring-foreground": "#ffffff",
    },
  },
  nord: {
    name: "Nord",
    scheme: "dark",
    tokens: {
      "--color-background": "#2e3440",
      "--color-foreground": "#eceff4",
      "--color-card": "#3b4252",
      "--color-primary": "#88c0d0",
      "--color-primary-foreground": "#2e3440",
      "--color-accent": "#4c566a",
      "--color-accent-foreground": "#eceff4",
      "--color-selection": "#88c0d0",
      "--color-selection-foreground": "#2e3440",
      "--color-secondary": "#4c566a",
      "--color-secondary-foreground": "#eceff4",
      "--color-muted": "#434c5e",
      "--color-muted-foreground": "#d8dee9",
      "--color-border": "#81a1c1",
      "--color-ring": "#f2dca6",
      "--color-destructive": "#ff9aa3",
      "--color-destructive-foreground": "#2e3440",
      "--color-success": "#a3be8c",
      "--color-warning": "#ebcb8b",
      "--color-scrim": DEFAULT_COMPONENT_THEME["--color-scrim"],
      "--color-hover": "#626c84",
      "--color-ring-foreground": "#2e3440",
    },
  },
  dracula: {
    name: "Dracula",
    scheme: "dark",
    tokens: {
      "--color-background": "#21222c",
      "--color-foreground": "#f8f8f2",
      "--color-card": "#2f3140",
      "--color-primary": "#bd93f9",
      "--color-primary-foreground": "#21222c",
      "--color-accent": "#44475a",
      "--color-accent-foreground": "#f8f8f2",
      "--color-selection": "#bd93f9",
      "--color-selection-foreground": "#21222c",
      "--color-secondary": "#44475a",
      "--color-secondary-foreground": "#f8f8f2",
      "--color-muted": "#383a4a",
      "--color-muted-foreground": "#c5c9dc",
      "--color-border": "#6b7cae",
      "--color-ring": "#8be9fd",
      "--color-destructive": "#ff7b7b",
      "--color-destructive-foreground": "#21222c",
      "--color-success": "#50fa7b",
      "--color-warning": "#f1fa8c",
      "--color-scrim": DEFAULT_COMPONENT_THEME["--color-scrim"],
      "--color-hover": "#5b5f78",
      "--color-ring-foreground": "#21222c",
    },
  },
  gruvbox: {
    name: "Gruvbox",
    scheme: "dark",
    tokens: {
      "--color-background": "#1d2021",
      "--color-foreground": "#ebdbb2",
      "--color-card": "#32302f",
      "--color-primary": "#d79921",
      "--color-primary-foreground": "#1d2021",
      "--color-accent": "#504945",
      "--color-accent-foreground": "#ebdbb2",
      "--color-selection": "#d79921",
      "--color-selection-foreground": "#1d2021",
      "--color-secondary": "#504945",
      "--color-secondary-foreground": "#ebdbb2",
      "--color-muted": "#3c3836",
      "--color-muted-foreground": "#c0b496",
      "--color-border": "#928374",
      "--color-ring": "#fabd2f",
      "--color-destructive": "#fb6a55",
      "--color-destructive-foreground": "#1d2021",
      "--color-success": "#b8bb26",
      "--color-warning": "#fabd2f",
      "--color-scrim": DEFAULT_COMPONENT_THEME["--color-scrim"],
      "--color-hover": "#685f5a",
      "--color-ring-foreground": "#1d2021",
    },
  },
  "solarized-light": {
    name: "Solarized Light",
    scheme: "light",
    tokens: {
      "--color-background": "#eee8d5",
      "--color-foreground": "#073642",
      "--color-card": "#fdf6e3",
      "--color-primary": "#105082",
      "--color-primary-foreground": "#fdf6e3",
      "--color-accent": "#cfe3ee",
      "--color-accent-foreground": "#073642",
      "--color-selection": "#9fd0e8",
      "--color-selection-foreground": "#073642",
      "--color-secondary": "#d8d1bb",
      "--color-secondary-foreground": "#073642",
      "--color-muted": "#e3dcc6",
      "--color-muted-foreground": "#4a5f66",
      "--color-border": "#768585",
      "--color-ring": "#5b5fb8",
      "--color-destructive": "#b3261e",
      "--color-destructive-foreground": "#fdf6e3",
      "--color-success": "#4d6100",
      "--color-warning": "#8a5a00",
      "--color-scrim": DEFAULT_COMPONENT_THEME["--color-scrim"],
      "--color-hover": "#bfb8a2",
      "--color-ring-foreground": "#fdf6e3",
    },
  },
  "high-contrast": {
    name: "High contrast",
    scheme: "dark",
    tokens: {
      "--color-background": "#000000",
      "--color-foreground": "#ffffff",
      "--color-card": "#1a1a1a",
      "--color-primary": "#ffff00",
      "--color-primary-foreground": "#000000",
      "--color-accent": "#0000cc",
      "--color-accent-foreground": "#ffffff",
      "--color-selection": "#ffff00",
      "--color-selection-foreground": "#000000",
      "--color-secondary": "#595959",
      "--color-secondary-foreground": "#ffffff",
      "--color-muted": "#262626",
      "--color-muted-foreground": "#ffffff",
      "--color-border": "#ffffff",
      "--color-ring": "#33bbff",
      "--color-destructive": "#ff7b7b",
      "--color-destructive-foreground": "#000000",
      "--color-success": "#00ff66",
      "--color-warning": "#ffcc00",
      "--color-scrim": DEFAULT_COMPONENT_THEME["--color-scrim"],
      "--color-hover": "#404040",
      "--color-ring-foreground": "#000000",
    },
  },
};

export const THEMES: Readonly<Record<ThemeMode, TokenSet>> = {
  dark: THEME_INFO.dark.tokens,
  light: THEME_INFO.light.tokens,
  nord: THEME_INFO.nord.tokens,
  dracula: THEME_INFO.dracula.tokens,
  gruvbox: THEME_INFO.gruvbox.tokens,
  "solarized-light": THEME_INFO["solarized-light"].tokens,
  "high-contrast": THEME_INFO["high-contrast"].tokens,
};

/** The editable tokens: the editor picks opaque colours, so the translucent scrim keeps its default. */
export const TOKEN_NAMES = Object.keys(DEFAULT_COMPONENT_THEME).filter(
  (name): name is TokenName => Object.hasOwn(THEMES.light, name) && name !== "--color-scrim",
);
