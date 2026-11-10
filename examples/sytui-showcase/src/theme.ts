import { DEFAULT_COMPONENT_THEME } from "sytui";

export type ThemeMode = "dark" | "light";

/** The component tokens of each mode; `ThemeProvider` swaps them at runtime. */
export const THEMES: Readonly<Record<ThemeMode, Readonly<Record<string, string>>>> = {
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
