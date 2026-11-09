export {
  createThemeScopeHost,
  normalizeThemeVariables,
  ROOT_THEME_SCOPE_ID,
  THEME_SCOPE_LIMITS,
  themeVariablesSignature,
} from "./scope-host.ts";
export type {
  ThemeScopeHost,
  ThemeScopeSink,
  ThemeScopeUpdate,
  ThemeVariables,
} from "./scope-host.ts";
export { ThemeProvider, ThemeScopeHostContext, useThemeScope } from "./theme-provider.ts";
export type { ThemeProviderProps, ThemeScopeContextValue } from "./theme-provider.ts";
