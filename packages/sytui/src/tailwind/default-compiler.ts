import { componentThemeCss } from "../components/shared/tokens.ts";
import {
  createTailwindCompiler,
  type TailwindCompiler,
  type TailwindCompilerOptions,
} from "./compiler.ts";

let defaultCompiler: Promise<TailwindCompiler> | undefined;

/**
 * `options` with the component tokens declared first, so the default `className` of every
 * component resolves without configuration. The application's own `@theme` comes after and wins.
 */
export function withComponentTheme(options: TailwindCompilerOptions = {}): TailwindCompilerOptions {
  // On the app's first line, so the line numbers of reports stay those of its own file.
  const tokens = componentThemeCss().replaceAll("\n", " ");
  return {
    ...options,
    theme: options.theme === undefined ? tokens : `${tokens} ${options.theme}`,
  };
}

/**
 * The default-theme compiler, shared by every application without its own `@theme`. It is built
 * on first use rather than at import so loading the package stays cheap.
 */
export function defaultTailwindCompiler(): Promise<TailwindCompiler> {
  defaultCompiler ??= createTailwindCompiler(withComponentTheme());
  return defaultCompiler;
}
