export {
  createThemeScopeHost,
  normalizeThemeVariables,
  ROOT_THEME_SCOPE_ID,
  themeVariablesSignature,
} from "./scope-host.ts";
export type {
  SpacingDensity,
  ThemeScopeHost,
  ThemeScopeUpdate,
  ThemeVariables,
} from "./scope-host.ts";
export { ThemeProvider, ThemeScopeHostContext, useThemeScope } from "./theme-provider.ts";
export type { ThemeProviderProps, ThemeScopeContextValue } from "./theme-provider.ts";
