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
    "--color-background": "#fafafa",
    "--color-foreground": "#18181b",
    "--color-primary": "#0369a1",
    "--color-primary-foreground": "#f0f9ff",
    "--color-muted": "#e4e4e7",
    "--color-muted-foreground": "#52525b",
    "--color-border": "#a1a1aa",
    "--color-ring": "#0369a1",
    "--color-destructive": "#dc2626",
    "--color-destructive-foreground": "#fafafa",
  },
};

export const TOKEN_NAMES = Object.keys(DEFAULT_COMPONENT_THEME) as readonly TokenName[];
