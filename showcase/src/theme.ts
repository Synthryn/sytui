import { DEFAULT_COMPONENT_THEME } from "sytui";

export type ThemeMode = "dark" | "light";

/** A `--color-*` token name of the default component theme. */
export type TokenName = keyof typeof DEFAULT_COMPONENT_THEME;

/** One value per token. */
export type TokenSet = Readonly<Record<TokenName, string>>;

/** The component tokens of each mode; `ThemeProvider` swaps them at runtime. */
export const THEMES: Readonly<Record<ThemeMode, TokenSet>> = {
  dark: DEFAULT_COMPONENT_THEME,
  light: {
    "--color-background": "#f4f4f5",
    "--color-foreground": "#18181b",
    "--color-card": "#ffffff",
    "--color-primary": "#4338ca",
    "--color-primary-foreground": "#ffffff",
    "--color-accent": "#dfe3ff",
    "--color-accent-foreground": "#18181b",
    "--color-secondary": "#e4e4e7",
    "--color-secondary-foreground": "#18181b",
    "--color-muted": "#ececef",
    "--color-muted-foreground": "#52525b",
    "--color-border": "#85858f",
    "--color-ring": "#4338ca",
    "--color-destructive": "#b91c1c",
    "--color-destructive-foreground": "#ffffff",
  },
};

export const TOKEN_NAMES = Object.keys(DEFAULT_COMPONENT_THEME) as readonly TokenName[];
